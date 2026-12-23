param(
    [ValidateSet("all", "ecommerce", "fintech", "monolith", "ai")]
    [string]$Project = "all",
    [string]$BaseUrl = "http://localhost:8080"
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

function Invoke-Aine {
    param(
        [string]$Method,
        [string]$Path,
        [string]$Workspace = "",
        [string]$Body = "",
        [string]$FilePath = "",
        [string]$ContentType = "application/json"
    )
    $headers = @{}
    if ($Workspace -ne "") {
        $headers["X-Atlas-Workspace"] = $Workspace
    }
    $url = "$BaseUrl$Path"
    $params = @{
        Method      = $Method
        Uri         = $url
        Headers     = $headers
        ContentType = $ContentType
    }
    if ($FilePath -ne "") {
        $params["Body"] = [System.IO.File]::ReadAllBytes($FilePath)
    } elseif ($Body -ne "") {
        $params["Body"] = [System.Text.Encoding]::UTF8.GetBytes($Body)
    }
    return Invoke-RestMethod @params
}

function Ensure-Workspace {
    param([string]$Id, [string]$Name, [string]$Description)
    $payload = @{ id = $Id; name = $Name; description = $Description } | ConvertTo-Json -Compress
    try {
        $null = Invoke-Aine -Method "POST" -Path "/api/workspaces" -Body $payload
    } catch {
        # Workspace may already exist; ignore 409 / duplicate errors and reset topology cleanly
    }
    $null = Invoke-Aine -Method "DELETE" -Path "/api/topology" -Workspace $Id
}

function Load-Ecommerce {
    $ws = "ecommerce-outbox"
    $dir = Join-Path $Root "01-ecommerce-outbox"
    Write-Host "[1/4] Loading Event-Driven E-Commerce into workspace '$ws'..." -ForegroundColor Cyan
    Ensure-Workspace -Id $ws -Name "01 · E-Commerce Outbox" -Description "Event-driven microservices with Kafka, PostgreSQL Outbox/Inbox, Redis, OTLP & Iris"

    $null = Invoke-Aine -Method "POST" -Path "/api/ingest/compose" -Workspace $ws -FilePath (Join-Path $dir "docker-compose.yml") -ContentType "application/x-yaml"
    $null = Invoke-Aine -Method "POST" -Path "/v1/traces" -Workspace $ws -FilePath (Join-Path $dir "otlp-traces.json")
    $null = Invoke-Aine -Method "POST" -Path "/v1/logs" -Workspace $ws -FilePath (Join-Path $dir "otlp-logs.json")
    $null = Invoke-Aine -Method "POST" -Path "/v1/metrics" -Workspace $ws -FilePath (Join-Path $dir "otlp-metrics.json")
    $null = Invoke-Aine -Method "POST" -Path "/api/services/svc:order-service/snapshot?version=1.0.0" -Workspace $ws -FilePath (Join-Path $dir "iris-facts-order-service.json")
    $null = Invoke-Aine -Method "POST" -Path "/api/services/svc:payment-service/snapshot?version=1.0.0" -Workspace $ws -FilePath (Join-Path $dir "iris-facts-payment-service.json")
    $null = Invoke-Aine -Method "PUT" -Path "/api/flows/flow-checkout" -Workspace $ws -FilePath (Join-Path $dir "user-flow-checkout.json")
    # Capture v1.0 baseline snapshot for Release Diff, then ingest v2.0 (adds loyalty-service)
    $null = Invoke-Aine -Method "POST" -Path "/api/snapshots" -Workspace $ws -Body '{"label":"v1.0.0 (baseline)"}'
    $null = Invoke-Aine -Method "POST" -Path "/api/ingest/compose" -Workspace $ws -FilePath (Join-Path $dir "docker-compose.v2.yml") -ContentType "application/x-yaml"
    Write-Host "      Done: $BaseUrl/?workspace=$ws" -ForegroundColor Green
}

function Load-Fintech {
    $ws = "fintech-k8s"
    $dir = Join-Path $Root "02-fintech-k8s-cloud"
    Write-Host "[2/4] Loading Multi-Domain FinTech (K8s + Cloud) into workspace '$ws'..." -ForegroundColor Cyan
    Ensure-Workspace -Id $ws -Name "02 · FinTech K8s & Cloud" -Description "Multi-domain Kubernetes platform + AWS RDS/MSK/SQS + SEV-1 incident triage"

    $null = Invoke-Aine -Method "POST" -Path "/api/ingest/k8s" -Workspace $ws -FilePath (Join-Path $dir "k8s-manifests.yaml") -ContentType "application/x-yaml"
    try {
        $null = Invoke-Aine -Method "POST" -Path "/api/ingest/cloud" -Workspace $ws -FilePath (Join-Path $dir "cloud-inventory.json")
    } catch {
        Write-Host "      Note: /api/ingest/cloud skipped (Enterprise feature)" -ForegroundColor Yellow
    }
    $null = Invoke-Aine -Method "POST" -Path "/v1/traces" -Workspace $ws -FilePath (Join-Path $dir "otlp-incident-traces.json")
    $null = Invoke-Aine -Method "POST" -Path "/v1/logs" -Workspace $ws -FilePath (Join-Path $dir "otlp-incident-logs.json")
    Write-Host "      Done: $BaseUrl/?workspace=$ws" -ForegroundColor Green
}

function Load-Monolith {
    $ws = "monolith-migration"
    $dir = Join-Path $Root "03-monolith-to-microservices"
    Write-Host "[3/4] Loading Strangler Fig Migration into workspace '$ws'..." -ForegroundColor Cyan
    Ensure-Workspace -Id $ws -Name "03 · Monolith Migration" -Description "Strangler Fig planning with Board Editor 2.0 (Fork + Blank), Iris cycles & PR Bot"

    $null = Invoke-Aine -Method "POST" -Path "/api/ingest/compose" -Workspace $ws -FilePath (Join-Path $dir "docker-compose.as-is.yml") -ContentType "application/x-yaml"
    $null = Invoke-Aine -Method "POST" -Path "/api/services/svc:shop-monolith/snapshot?version=9.18.3" -Workspace $ws -FilePath (Join-Path $dir "iris-facts-monolith.json")
    $null = Invoke-Aine -Method "PUT" -Path "/api/drafts/plan-strangler-phase-1" -Workspace $ws -FilePath (Join-Path $dir "draft-migration-plan.json")
    $null = Invoke-Aine -Method "PUT" -Path "/api/drafts/blank-loyalty-greenfield" -Workspace $ws -FilePath (Join-Path $dir "draft-blank-greenfield.json")
    Write-Host "      Done: $BaseUrl/?workspace=$ws" -ForegroundColor Green
}

function Load-AI {
    $ws = "ai-streaming"
    $dir = Join-Path $Root "04-ai-data-streaming"
    Write-Host "[4/4] Loading Polyglot AI / RAG & Streaming into workspace '$ws'..." -ForegroundColor Cyan
    Ensure-Workspace -Id $ws -Name "04 · AI & Data Streaming" -Description "Polyglot RAG pipeline with RabbitMQ, MongoDB, pgvector, Redis, Live Embed SVG & MCP"

    $null = Invoke-Aine -Method "POST" -Path "/api/ingest/compose" -Workspace $ws -FilePath (Join-Path $dir "docker-compose.yml") -ContentType "application/x-yaml"
    $null = Invoke-Aine -Method "POST" -Path "/v1/traces" -Workspace $ws -FilePath (Join-Path $dir "otlp-ai-traces.json")
    $null = Invoke-Aine -Method "POST" -Path "/v1/logs" -Workspace $ws -FilePath (Join-Path $dir "otlp-ai-logs.json")
    $null = Invoke-Aine -Method "PUT" -Path "/api/flows/flow-rag-pipeline" -Workspace $ws -FilePath (Join-Path $dir "user-flow-rag.json")
    Write-Host "      Done: $BaseUrl/?workspace=$ws" -ForegroundColor Green
}

# Verify server health first
try {
    $health = Invoke-RestMethod -Uri "$BaseUrl/api/health" -Method GET
    Write-Host "Connected to All In Eye (schema $($health.schemaVersion)) at $BaseUrl" -ForegroundColor White
} catch {
    Write-Error "Cannot reach All In Eye at $BaseUrl. Start it first: cd backend; go run ./cmd/aine -addr :8080"
    exit 1
}

switch ($Project) {
    "all"       { Load-Ecommerce; Load-Fintech; Load-Monolith; Load-AI }
    "ecommerce" { Load-Ecommerce }
    "fintech"   { Load-Fintech }
    "monolith"  { Load-Monolith }
    "ai"        { Load-AI }
}

Write-Host ""
Write-Host "All requested showcase projects loaded successfully!" -ForegroundColor Green
