#!/usr/bin/env bash
set -euo pipefail

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

REPO_SLUG="HonestArchitector/All-In-Eye"
MAX_BASELINE_FILES=200
MAX_TARBALL_BYTES=67108864
MAX_META_BYTES=1048576

log() {
  printf 'aine-pr-action: %s\n' "$*" >&2
}

die() {
  printf 'aine-pr-action: ERROR: %s\n' "$*" >&2
  exit 1
}

to_lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

normalize_rel_path() {
  local raw="$1"
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  while [[ "$raw" == ./* ]]; do
    raw="${raw#./}"
  done
  raw="${raw%/}"
  if [[ -z "$raw" || "$raw" == "." ]]; then
    return 1
  fi
  if [[ "$raw" == /* || "$raw" == -* ]]; then
    die "disallowed path (must be relative and not start with '-'): $raw"
  fi
  local IFS='/'
  local parts
  read -r -a parts <<< "$raw"
  for part in "${parts[@]}"; do
    if [[ "$part" == ".." ]]; then
      die "path traversal ('..') is not allowed: $raw"
    fi
  done
  printf '%s' "$raw"
}

validate_path_list() {
  local spec="$1"
  local cleaned=()
  local IFS=','
  local items
  read -r -a items <<< "$spec"
  local item rel
  for item in ${items[@]+"${items[@]}"}; do
    if ! rel="$(normalize_rel_path "$item")"; then
      continue
    fi
    cleaned+=("$rel")
  done
  local joined=""
  local p
  for p in ${cleaned[@]+"${cleaned[@]}"}; do
    if [[ -n "$joined" ]]; then
      joined+=","
    fi
    joined+="$p"
  done
  printf '%s' "$joined"
}

validate_git_ref() {
  local ref="$1"
  if [[ -z "$ref" ]]; then
    die "empty git base ref"
  fi
  if [[ "$ref" == -* || "$ref" == *".."* || "$ref" =~ [[:space:]\~\^\:\?\*\[\\] ]]; then
    die "invalid git base ref: $ref"
  fi
}

detect_os_arch() {
  local uname_s uname_m os arch
  uname_s="$(uname -s)"
  uname_m="$(uname -m)"

  case "$uname_s" in
    Linux) os="linux" ;;
    Darwin) os="darwin" ;;
    *) die "unsupported runner OS: $uname_s (supported: Linux, Darwin)" ;;
  esac

  case "$uname_m" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) die "unsupported runner architecture: $uname_m (supported: amd64, arm64)" ;;
  esac

  printf '%s %s' "$os" "$arch"
}

build_from_source() {
  local action_dir="$1"
  local out_bin="$2"
  if [[ ! -f "${action_dir}/backend/cmd/aine-pr/main.go" ]]; then
    die "cannot build from source: ${action_dir}/backend/cmd/aine-pr/main.go not found"
  fi
  command -v go >/dev/null 2>&1 || die "Go toolchain is required when version=source"
  log "building aine-pr from source..."
  (cd "${action_dir}/backend" && go build -trimpath -o "$out_bin" ./cmd/aine-pr)
}

resolve_latest_tag() {
  local api_url="https://api.github.com/repos/${REPO_SLUG}/releases/latest"
  local status
  status="$(curl --proto '=https' --proto-redir '=https' --tlsv1.2 \
    --connect-timeout 10 --max-time 60 --max-filesize "$MAX_META_BYTES" \
    -sS -o "$WORK_DIR/release.json" -w '%{http_code}' \
    -H 'Accept: application/vnd.github+json' \
    -H 'User-Agent: aine-pr-action' \
    "$api_url")" || return 1
  if [[ "$status" == "404" ]]; then
    return 44
  fi
  if [[ "$status" -lt 200 || "$status" -ge 300 ]]; then
    log "GitHub releases API returned HTTP $status"
    return 1
  fi
  local tag=""
  if command -v jq >/dev/null 2>&1; then
    tag="$(jq -r '.tag_name // empty' "$WORK_DIR/release.json")"
  elif command -v python3 >/dev/null 2>&1; then
    tag="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("tag_name",""))' "$WORK_DIR/release.json")"
  else
    tag="$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$WORK_DIR/release.json" | head -n 1)"
  fi
  if [[ -z "$tag" ]]; then
    return 1
  fi
  printf '%s' "$tag"
}

verify_sha256() {
  local sums_file="$1"
  local archive_name="$2"
  local dir="$3"
  local expected
  expected="$(awk -v name="$archive_name" '($2 == name || $2 == "*" name) { print $1; exit }' "$sums_file")"
  if [[ -z "$expected" ]]; then
    die "checksum entry for ${archive_name} not found in SHA256SUMS.txt"
  fi
  if [[ ! "$expected" =~ ^[0-9a-fA-F]{64}$ ]]; then
    die "invalid SHA-256 checksum format for ${archive_name}"
  fi
  local check_file="$WORK_DIR/expected.sha256"
  printf '%s  %s\n' "$expected" "$archive_name" > "$check_file"
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dir" && sha256sum -c "$check_file" >&2)
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$dir" && shasum -a 256 -c "$check_file" >&2)
  else
    die "neither sha256sum nor shasum is available to verify release checksum"
  fi
}

install_binary() {
  local action_dir="${GITHUB_ACTION_PATH:-}"
  local version="${INPUT_VERSION:-latest}"
  local bin_path="$WORK_DIR/aine-pr"

  if [[ "$version" == "source" ]]; then
    [[ -n "$action_dir" ]] || die "GITHUB_ACTION_PATH is required when version=source"
    build_from_source "$action_dir" "$bin_path"
    printf '%s' "$bin_path"
    return 0
  fi

  local os arch tag=""
  read -r os arch <<< "$(detect_os_arch)"

  if [[ "$version" == "latest" ]]; then
    local rc=0
    tag="$(resolve_latest_tag)" || rc=$?
    if [[ "$rc" -eq 44 && -n "$action_dir" && -f "${action_dir}/backend/cmd/aine-pr/main.go" ]]; then
      log "no published GitHub release found yet; falling back to building from action source"
      build_from_source "$action_dir" "$bin_path"
      printf '%s' "$bin_path"
      return 0
    fi
    if [[ "$rc" -ne 0 || -z "$tag" ]]; then
      die "failed to resolve latest release tag for ${REPO_SLUG}"
    fi
  else
    tag="$version"
  fi

  if [[ "$tag" == *".."* || ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.]+)?$ ]]; then
    die "invalid release version tag: $tag"
  fi

  local dir_name="aine_${tag}_${os}_${arch}"
  local archive_name="${dir_name}.tar.gz"
  local base_url="https://github.com/${REPO_SLUG}/releases/download/${tag}"
  local dl_dir="$WORK_DIR/download"
  mkdir -p "$dl_dir"

  log "downloading ${archive_name} from ${tag} release..."
  local archive_status
  archive_status="$(curl --proto '=https' --proto-redir '=https' --tlsv1.2 \
    --connect-timeout 10 --max-time 60 --max-filesize "$MAX_TARBALL_BYTES" \
    -sSL -o "${dl_dir}/${archive_name}" -w '%{http_code}' \
    "${base_url}/${archive_name}")" || die "failed to download ${archive_name}"
  if [[ "$archive_status" -lt 200 || "$archive_status" -ge 300 ]]; then
    if [[ "$archive_status" == "404" && "$version" == "latest" && -n "$action_dir" && -f "${action_dir}/backend/cmd/aine-pr/main.go" ]]; then
      log "release archive ${archive_name} returned 404; falling back to building from action source"
      build_from_source "$action_dir" "$bin_path"
      printf '%s' "$bin_path"
      return 0
    fi
    die "failed to download ${archive_name}: HTTP ${archive_status}"
  fi

  curl --proto '=https' --proto-redir '=https' --tlsv1.2 \
    --connect-timeout 10 --max-time 60 --max-filesize "$MAX_META_BYTES" \
    -fsSL -o "${dl_dir}/SHA256SUMS.txt" \
    "${base_url}/SHA256SUMS.txt" || die "failed to download SHA256SUMS.txt"

  verify_sha256 "${dl_dir}/SHA256SUMS.txt" "$archive_name" "$dl_dir"

  # Reject archives containing non-regular/non-directory entries (symlinks, devices, FIFOs).
  local verbose_line
  while IFS= read -r verbose_line; do
    [[ -z "$verbose_line" ]] && continue
    local mode_char="${verbose_line:0:1}"
    if [[ "$mode_char" != "-" && "$mode_char" != "d" ]]; then
      die "unsafe entry type detected inside archive: $verbose_line"
    fi
  done < <(tar -tvzf "${dl_dir}/${archive_name}")

  # Reject archives containing absolute paths or parent traversals.
  local entry
  while IFS= read -r entry; do
    if [[ "$entry" == /* || "$entry" == *".."* ]]; then
      die "unsafe entry detected inside archive: $entry"
    fi
  done < <(tar -tzf "${dl_dir}/${archive_name}")

  local member="${dir_name}/aine-pr"
  local extract_dir="$WORK_DIR/extract"
  mkdir -p "$extract_dir"
  tar -xzf "${dl_dir}/${archive_name}" --no-same-owner --no-same-permissions -C "$extract_dir" -- "$member" \
    || die "failed to extract ${member} from ${archive_name}"
  local extracted_bin="${extract_dir}/${member}"
  if [[ ! -f "$extracted_bin" || -L "$extracted_bin" ]]; then
    die "extracted binary is missing or not a regular file: ${member}"
  fi
  chmod +x "$extracted_bin"
  mv "$extracted_bin" "$bin_path"
  printf '%s' "$bin_path"
}

resolve_base_git_ref() {
  local requested="${INPUT_BASE_REF:-${GH_BASE_REF:-}}"
  if [[ -z "$requested" ]]; then
    return 1
  fi
  validate_git_ref "$requested"
  if git rev-parse --verify --quiet "refs/remotes/origin/${requested}^{commit}" >/dev/null 2>&1; then
    printf 'origin/%s' "$requested"
    return 0
  fi
  if git rev-parse --verify --quiet "refs/heads/${requested}^{commit}" >/dev/null 2>&1; then
    printf '%s' "$requested"
    return 0
  fi
  if git rev-parse --verify --quiet "${requested}^{commit}" >/dev/null 2>&1; then
    printf '%s' "$requested"
    return 0
  fi
  return 1
}

extract_base_manifests() {
  local git_ref="$1"
  local spec="$2"
  local dest_root="$3"
  local count=0
  local extracted=()

  local IFS=','
  local items
  read -r -a items <<< "$spec"
  for item in ${items[@]+"${items[@]}"}; do
    local rel
    if ! rel="$(normalize_rel_path "$item")"; then
      continue
    fi
    local obj_type
    obj_type="$(git cat-file -t "${git_ref}:${rel}" 2>/dev/null || true)"
    if [[ -z "$obj_type" ]]; then
      continue
    fi
    if [[ "$obj_type" == "blob" ]]; then
      if [[ "$count" -ge "$MAX_BASELINE_FILES" ]]; then
        die "baseline manifest count exceeded limit of ${MAX_BASELINE_FILES}"
      fi
      local out_file="${dest_root}/${rel}"
      mkdir -p "$(dirname "$out_file")"
      git show -- "${git_ref}:${rel}" > "$out_file"
      extracted+=("$out_file")
      count=$((count + 1))
    elif [[ "$obj_type" == "tree" ]]; then
      local dir_files=0
      local tree_line
      while IFS= read -r tree_line; do
        [[ -z "$tree_line" ]] && continue
        local meta="${tree_line%%$'\t'*}"
        local rel_file="${tree_line#*$'\t'}"
        local mode="${meta%% *}"
        # Skip symlinks (120000) and gitlinks/submodules (160000); allow regular blobs only.
        if [[ "$mode" != "100644" && "$mode" != "100755" ]]; then
          continue
        fi
        case "$rel_file" in
          *.yaml|*.yml|*.YAML|*.YML|*.Yaml|*.Yml) ;;
          *) continue ;;
        esac
        if [[ "$count" -ge "$MAX_BASELINE_FILES" ]]; then
          die "baseline manifest count exceeded limit of ${MAX_BASELINE_FILES}"
        fi
        local clean_rel
        clean_rel="$(normalize_rel_path "$rel_file")"
        local out_file="${dest_root}/${clean_rel}"
        mkdir -p "$(dirname "$out_file")"
        git show -- "${git_ref}:${clean_rel}" > "$out_file"
        count=$((count + 1))
        dir_files=$((dir_files + 1))
      done < <(git -c core.quotepath=false ls-tree -r "$git_ref" -- "$rel")
      if [[ "$dir_files" -gt 0 ]]; then
        extracted+=("${dest_root}/${rel}")
      fi
    fi
  done

  local joined=""
  local p
  for p in ${extracted[@]+"${extracted[@]}"}; do
    if [[ -n "$joined" ]]; then
      joined+=","
    fi
    joined+="$p"
  done
  printf '%s' "$joined"
}

main() {
  local bin
  bin="$(install_binary)"

  local compose_spec="${INPUT_COMPOSE_FILES:-}"
  local k8s_spec="${INPUT_K8S_PATHS:-}"
  local codeowners="${INPUT_CODEOWNERS:-}"
  local catalog="${INPUT_CATALOG:-}"
  local facts="${INPUT_FACTS:-}"

  # Validate all user-supplied workspace paths before use.
  [[ -n "$compose_spec" ]] && compose_spec="$(validate_path_list "$compose_spec")"
  [[ -n "$k8s_spec" ]] && k8s_spec="$(validate_path_list "$k8s_spec")"
  [[ -n "$catalog" ]] && catalog="$(validate_path_list "$catalog")"
  [[ -n "$codeowners" ]] && codeowners="$(normalize_rel_path "$codeowners")"
  [[ -n "$facts" ]] && facts="$(normalize_rel_path "$facts")"

  # Auto-detect manifests when neither compose-files nor k8s-paths is specified.
  if [[ -z "$compose_spec" && -z "$k8s_spec" ]]; then
    if [[ -f "docker-compose.yml" ]]; then
      compose_spec="docker-compose.yml"
    elif [[ -f "docker-compose.yaml" ]]; then
      compose_spec="docker-compose.yaml"
    fi
    if [[ -d "deploy/k8s" ]]; then
      k8s_spec="deploy/k8s"
    elif [[ -d "k8s" ]]; then
      k8s_spec="k8s"
    fi
  fi

  if [[ -z "$codeowners" ]]; then
    for candidate in ".github/CODEOWNERS" "CODEOWNERS" "docs/CODEOWNERS"; do
      if [[ -f "$candidate" ]]; then
        codeowners="$candidate"
        break
      fi
    done
  fi

  if [[ -z "$catalog" && -f "catalog-info.yaml" ]]; then
    catalog="catalog-info.yaml"
  fi

  local report_path="${RUNNER_TEMP:-$WORK_DIR}/aine-pr-report.md"
  local args=()

  if [[ -n "${INPUT_AINE_URL:-}" ]]; then
    args+=("-aine-url" "$INPUT_AINE_URL")
    if [[ -n "${INPUT_WORKSPACE:-}" ]]; then
      args+=("-workspace" "$INPUT_WORKSPACE")
    fi
  else
    local base_ref=""
    if base_ref="$(resolve_base_git_ref)"; then
      if [[ -n "$compose_spec" ]]; then
        local base_compose
        base_compose="$(extract_base_manifests "$base_ref" "$compose_spec" "$WORK_DIR/base-compose")"
        if [[ -n "$base_compose" ]]; then
          args+=("-base-compose" "$base_compose")
        fi
      fi
      if [[ -n "$k8s_spec" ]]; then
        local base_k8s
        base_k8s="$(extract_base_manifests "$base_ref" "$k8s_spec" "$WORK_DIR/base-k8s")"
        if [[ -n "$base_k8s" ]]; then
          args+=("-base-k8s" "$base_k8s")
        fi
      fi
    else
      log "base git ref not found locally; running with empty baseline (set fetch-depth: 0 for full diff)"
    fi
  fi

  [[ -n "$compose_spec" ]] && args+=("-compose" "$compose_spec")
  [[ -n "$k8s_spec" ]] && args+=("-k8s" "$k8s_spec")
  [[ -n "$codeowners" ]] && args+=("-codeowners" "$codeowners")
  [[ -n "$catalog" ]] && args+=("-catalog" "$catalog")

  if [[ -n "$facts" ]]; then
    args+=("-facts" "$facts")
    [[ -n "${INPUT_SERVICE:-}" ]] && args+=("-service" "$INPUT_SERVICE")
  fi

  local mermaid_flag comment_flag comment_if_empty_flag
  mermaid_flag="$(to_lower "${INPUT_MERMAID:-true}")"
  comment_flag="$(to_lower "${INPUT_COMMENT:-true}")"
  comment_if_empty_flag="$(to_lower "${INPUT_COMMENT_IF_EMPTY:-false}")"

  if [[ "$mermaid_flag" == "false" ]]; then
    args+=("-mermaid=false")
  else
    args+=("-mermaid=true")
  fi

  if [[ -n "${INPUT_FAIL_ON_FINDINGS:-}" ]]; then
    args+=("-fail-on-findings" "$INPUT_FAIL_ON_FINDINGS")
  fi

  if [[ "$comment_if_empty_flag" != "true" ]]; then
    args+=("-no-comment-if-empty")
  fi

  args+=("-out" "$report_path")

  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    args+=("-github-output" "$GITHUB_OUTPUT")
  fi

  local aine_token_env="${INPUT_AINE_TOKEN:-}"
  if [[ "$comment_flag" == "true" && -n "${INPUT_GITHUB_TOKEN:-}" && -n "${GH_REPOSITORY:-}" ]]; then
    if [[ -n "${GH_API_URL:-}" ]]; then
      args+=("-github-api-url" "$GH_API_URL")
    fi
    args+=("-github-repo" "$GH_REPOSITORY")
    if [[ -n "${GH_PR_NUMBER:-}" ]]; then
      args+=("-github-pr" "$GH_PR_NUMBER")
    fi
    AINE_TOKEN="$aine_token_env" \
    GITHUB_TOKEN="$INPUT_GITHUB_TOKEN" \
    GITHUB_EVENT_PATH="${GH_EVENT_PATH:-}" \
    "$bin" "${args[@]}"
  else
    AINE_TOKEN="$aine_token_env" \
    "$bin" "${args[@]}"
  fi
}

main "$@"
