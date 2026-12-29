import React, { useMemo } from "react";
import { ServiceDrilldown } from "../components/ServiceDrilldown";
import type {
  AineFacts,
  ResourceBinding,
  Service,
  ServiceSnapshotResponse,
} from "../domain/types";

export interface LabServiceDrilldownProps {
  facts: AineFacts;
  serviceName: string;
  serviceId?: string;
  language?: string;
  bindings?: ResourceBinding[];
  initialModuleId?: string | null;
  theme?: "light" | "dark";
  onBack?: () => void;
  className?: string;
  style?: React.CSSProperties;
}

export const LabServiceDrilldown: React.FC<LabServiceDrilldownProps> = ({
  facts,
  serviceName,
  serviceId,
  language,
  bindings,
  initialModuleId = null,
  theme = "light",
  onBack,
  className,
  style,
}) => {
  const slug = serviceName
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "");
  const resolvedId = serviceId ?? `service:${slug || "item"}`;
  const resolvedLanguage = language ?? facts.language ?? "unknown";

  const service: Service = useMemo(
    () => ({
      id: resolvedId,
      name: serviceName,
      language: resolvedLanguage,
      source: "snapshot",
      hasSnapshot: true,
      snapshotVersion: facts.schemaVersion,
      lastSeen: "",
    }),
    [resolvedId, serviceName, resolvedLanguage, facts.schemaVersion]
  );

  const snapshot: ServiceSnapshotResponse = useMemo(
    () => ({
      serviceId: resolvedId,
      version: facts.schemaVersion,
      language: resolvedLanguage,
      updatedAt: "",
      facts: {
        schemaVersion: facts.schemaVersion,
        language: resolvedLanguage,
        modules: facts.modules,
        edges: facts.edges,
        types: facts.types,
        typeEdges: facts.typeEdges,
      },
    }),
    [resolvedId, resolvedLanguage, facts]
  );

  const resolvedBindings = bindings ?? facts.resourceBindings;

  return (
    <div
      className={className ? `aine-lab-root ${className}` : "aine-lab-root"}
      data-theme={theme}
      style={style}
    >
      <ServiceDrilldown
        service={service}
        snapshot={snapshot}
        bindings={resolvedBindings}
        initialModuleId={initialModuleId}
        loading={false}
        error={null}
        theme={theme}
        onBack={onBack}
      />
    </div>
  );
};
