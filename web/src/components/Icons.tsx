import React from "react";
import type { ContainerKind, ResourceKind } from "../domain/types";

interface IconProps {
  size?: number;
  color?: string;
}

/** Geometric Iris Network logo for All In Eye (AINE): almond eye framing a hexagonal topology graph. */
export const AineLogo: React.FC<{ size?: number }> = ({ size = 28 }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
    {/* Outer almond eye silhouette */}
    <path
      d="M3 16C6.4 9.8 11 7 16 7C21 7 25.6 9.8 29 16C25.6 22.2 21 25 16 25C11 25 6.4 22.2 3 16Z"
      stroke="var(--accent)"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    {/* Hexagonal iris network + spokes */}
    <path
      d="M16 10.2L21 13.1V18.9L16 21.8L11 18.9V13.1L16 10.2Z"
      stroke="#06b6d4"
      strokeWidth="1.35"
      strokeLinejoin="round"
    />
    <path
      d="M16 10.2V16M21 13.1L16 16M21 18.9L16 16M16 21.8V16M11 18.9L16 16M11 13.1L16 16"
      stroke="#06b6d4"
      strokeWidth="1.05"
      opacity="0.7"
    />
    {/* 6 outer micro-nodes */}
    <circle cx="16" cy="10.2" r="1.35" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" />
    <circle cx="21" cy="13.1" r="1.35" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" />
    <circle cx="21" cy="18.9" r="1.35" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" />
    <circle cx="16" cy="21.8" r="1.35" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" />
    <circle cx="11" cy="18.9" r="1.35" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" />
    <circle cx="11" cy="13.1" r="1.35" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" />
    {/* Central core pupil node */}
    <circle cx="16" cy="16" r="2.5" fill="var(--accent)" />
    <circle cx="16" cy="16" r="1.0" fill="#06b6d4" />
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ size = 14, color = "var(--muted)" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="9" cy="9" r="5.5" stroke={color} strokeWidth="1.7" />
    <path d="M13.5 13.5L17 17" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

export const SunIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="3.5" stroke={color} strokeWidth="1.6" />
    <path
      d="M10 2.5V4.2M10 15.8V17.5M2.5 10H4.2M15.8 10H17.5M4.7 4.7L5.9 5.9M14.1 14.1L15.3 15.3M15.3 4.7L14.1 5.9M5.9 14.1L4.7 15.3"
      stroke={color}
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

export const MoonIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path
      d="M15.8 12.2A6.5 6.5 0 0 1 7.8 4.2A6.5 6.5 0 1 0 15.8 12.2Z"
      stroke={color}
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
  </svg>
);

export const SidebarIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="3" y="3.5" width="14" height="13" rx="2.5" stroke={color} strokeWidth="1.6" />
    <path d="M8 3.5V16.5" stroke={color} strokeWidth="1.6" />
  </svg>
);

export const InspectorIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="3" y="3.5" width="14" height="13" rx="2.5" stroke={color} strokeWidth="1.6" />
    <path d="M12.5 3.5V16.5" stroke={color} strokeWidth="1.6" />
  </svg>
);

export const DownloadIcon: React.FC<IconProps> = ({ size = 13, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 3.5V12.5M10 12.5L6.5 9M10 12.5L13.5 9" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M4 15.5H16" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

export const ChevronDownIcon: React.FC<IconProps> = ({ size = 12, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 6L8 10L12 6" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Clean inline SVG glyph for infrastructure containers (for HTML UI). */
export const ContainerIcon: React.FC<{ kind: ContainerKind } & IconProps> = ({
  kind,
  size = 15,
  color = "currentColor",
}) => {
  switch (kind) {
    case "redis":
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M11 2L4.5 11H10L9 18L15.5 9H10L11 2Z" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
        </svg>
      );
    case "kafka":
    case "rabbitmq":
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="5" cy="10" r="2.2" stroke={color} strokeWidth="1.6" />
          <circle cx="15" cy="5" r="2.2" stroke={color} strokeWidth="1.6" />
          <circle cx="15" cy="15" r="2.2" stroke={color} strokeWidth="1.6" />
          <path d="M7.1 9L12.9 6M7.1 11L12.9 14" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "postgres":
    case "mysql":
    case "mongodb":
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <ellipse cx="10" cy="5" rx="6" ry="2.5" stroke={color} strokeWidth="1.6" />
          <path d="M4 5V15C4 16.38 6.69 17.5 10 17.5C13.31 17.5 16 16.38 16 15V5" stroke={color} strokeWidth="1.6" />
          <path d="M4 10C4 11.38 6.69 12.5 10 12.5C13.31 12.5 16 11.38 16 10" stroke={color} strokeWidth="1.6" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="3.5" y="4" width="13" height="12" rx="2.5" stroke={color} strokeWidth="1.6" />
          <path d="M7 10H13" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
  }
};

export const ServiceIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 2.5L16.5 6.25V13.75L10 17.5L3.5 13.75V6.25L10 2.5Z" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M10 10V17.5M10 10L16.5 6.25M10 10L3.5 6.25" stroke={color} strokeWidth="1.4" strokeLinejoin="round" />
  </svg>
);

export const LockIcon: React.FC<IconProps> = ({ size = 13, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="4.5" y="9" width="11" height="8" rx="2" stroke={color} strokeWidth="1.7" />
    <path d="M7 9V6.5C7 4.84 8.34 3.5 10 3.5C11.66 3.5 13 4.84 13 6.5V9" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

export const BoardIcon: React.FC<IconProps> = ({ size = 13, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="3" y="3.5" width="14" height="13" rx="2.2" stroke={color} strokeWidth="1.6" />
    <path d="M7 8H13M7 12H11" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const CopyIcon: React.FC<IconProps> = ({ size = 13, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="7" y="7" width="9.5" height="9.5" rx="2" stroke={color} strokeWidth="1.6" />
    <path d="M13 7V5.5C13 4.4 12.1 3.5 11 3.5H5.5C4.4 3.5 3.5 4.4 3.5 5.5V11C3.5 12.1 4.4 13 5.5 13H7" stroke={color} strokeWidth="1.6" />
  </svg>
);

export const FitScreenIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path
      d="M3.5 7.5V5C3.5 4.17 4.17 3.5 5 3.5H7.5M12.5 3.5H15C15.83 3.5 16.5 4.17 16.5 5V7.5M16.5 12.5V15C16.5 15.83 15.83 16.5 15 16.5H12.5M7.5 16.5H5C4.17 16.5 3.5 15.83 3.5 15V12.5"
      stroke={color}
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** Compact SVG <g> glyph rendered inside resource tiles on the Atlas canvas. */
export const SvgResourceGlyph: React.FC<{
  kind?: ResourceKind;
  x: number;
  y: number;
  color: string;
}> = ({ kind, x, y, color }) => {
  return (
    <g transform={`translate(${x}, ${y})`} pointerEvents="none" opacity={0.9}>
      {kind === "topic" || kind === "queue" ? (
        <>
          <rect x="1" y="2.5" width="12" height="9" rx="2" stroke={color} strokeWidth="1.35" fill="none" />
          <path d="M4 5.5H10M4 8.5H8" stroke={color} strokeWidth="1.3" strokeLinecap="round" />
        </>
      ) : kind === "cache" ? (
        <path
          d="M8 1L3 7.5H7L6 13L11 6.5H7L8 1Z"
          stroke={color}
          strokeWidth="1.35"
          fill="none"
          strokeLinejoin="round"
        />
      ) : kind === "table" ? (
        <>
          <rect x="1.5" y="2" width="11" height="10" rx="1.8" stroke={color} strokeWidth="1.35" fill="none" />
          <path d="M1.5 5.5H12.5M5.5 5.5V12" stroke={color} strokeWidth="1.2" />
        </>
      ) : (
        <circle cx="7" cy="7" r="3.5" fill={color} />
      )}
    </g>
  );
};

/** Compact SVG <g> glyph rendered directly inside the Atlas SVG canvas. */
export const SvgContainerGlyph: React.FC<{
  kind: ContainerKind;
  x: number;
  y: number;
  color: string;
}> = ({ kind, x, y, color }) => {
  return (
    <g transform={`translate(${x}, ${y})`} pointerEvents="none">
      {kind === "redis" ? (
        <path d="M9.5 1L3.5 9.5H8.5L7.5 16L14 7.5H9L9.5 1Z" stroke={color} strokeWidth="1.5" fill="none" strokeLinejoin="round" />
      ) : kind === "kafka" || kind === "rabbitmq" ? (
        <>
          <circle cx="4" cy="8.5" r="2" stroke={color} strokeWidth="1.5" fill="none" />
          <circle cx="13" cy="4" r="2" stroke={color} strokeWidth="1.5" fill="none" />
          <circle cx="13" cy="13" r="2" stroke={color} strokeWidth="1.5" fill="none" />
          <path d="M5.9 7.6L11.1 4.9M5.9 9.4L11.1 12.1" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
        </>
      ) : kind === "http" ? (
        <>
          <circle cx="8.5" cy="8.5" r="6" stroke={color} strokeWidth="1.45" fill="none" />
          <path d="M2.8 8.5H14.2M8.5 2.5C10.4 4.4 10.4 12.6 8.5 14.5M8.5 2.5C6.6 4.4 6.6 12.6 8.5 14.5" stroke={color} strokeWidth="1.25" fill="none" />
        </>
      ) : kind === "other" ? (
        <rect x="3" y="3" width="11" height="11" rx="2.5" stroke={color} strokeWidth="1.5" fill="none" />
      ) : (
        <>
          <ellipse cx="8.5" cy="4" rx="5.5" ry="2.2" stroke={color} strokeWidth="1.5" fill="none" />
          <path d="M3 4V13C3 14.2 5.5 15.2 8.5 15.2C11.5 15.2 14 14.2 14 13V4" stroke={color} strokeWidth="1.5" fill="none" />
          <path d="M3 8.5C3 9.7 5.5 10.7 8.5 10.7C11.5 10.7 14 9.7 14 8.5" stroke={color} strokeWidth="1.4" fill="none" />
        </>
      )}
    </g>
  );
};

/* --- Unified 1.5px Stroke Chrome Icons (zero raw Unicode/emoji in UI) --- */

export const PointerIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3.5 2.5L12.5 8L8 9L6.5 13.5L3.5 2.5Z" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
  </svg>
);

export const BoxNodeIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="2.25" y="3.5" width="11.5" height="9" rx="2" stroke={color} strokeWidth="1.5" />
    <path d="M5 7H11M5 9.5H8.5" stroke={color} strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);

export const FrameContainerIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="2.25" y="2.5" width="11.5" height="11" rx="2.5" stroke={color} strokeWidth="1.5" strokeDasharray="3 2" />
    <path d="M5 5.5H9" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const ResourceDiamondIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <ellipse cx="8" cy="4.5" rx="4.75" ry="1.8" stroke={color} strokeWidth="1.5" />
    <path d="M3.25 4.5V11.5C3.25 12.5 5.38 13.3 8 13.3C10.62 13.3 12.75 12.5 12.75 11.5V4.5" stroke={color} strokeWidth="1.5" />
  </svg>
);

export const ArrowConnectIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3.5 12.5L12.5 3.5M12.5 3.5H7.5M12.5 3.5V8.5" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const NoteIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 2.75H13V9.5L9.5 13H3V2.75Z" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M9.5 13V9.5H13" stroke={color} strokeWidth="1.4" strokeLinejoin="round" />
  </svg>
);

export const TemplatesGridIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="2.25" y="2.25" width="4.75" height="4.75" rx="1" stroke={color} strokeWidth="1.45" />
    <rect x="9" y="2.25" width="4.75" height="4.75" rx="1" stroke={color} strokeWidth="1.45" />
    <rect x="2.25" y="9" width="4.75" height="4.75" rx="1" stroke={color} strokeWidth="1.45" />
    <rect x="9" y="9" width="4.75" height="4.75" rx="1" stroke={color} strokeWidth="1.45" />
  </svg>
);

export const LayersIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M8 2.25L13.5 5.25L8 8.25L2.5 5.25L8 2.25Z"
      stroke={color}
      strokeWidth="1.45"
      strokeLinejoin="round"
    />
    <path
      d="M2.5 8.15L8 11.15L13.5 8.15"
      stroke={color}
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M2.5 11.05L8 14.05L13.5 11.05"
      stroke={color}
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const AutoLayoutIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="2" y="2.5" width="4.5" height="4" rx="1" stroke={color} strokeWidth="1.4" />
    <rect x="9.5" y="2.5" width="4.5" height="4" rx="1" stroke={color} strokeWidth="1.4" />
    <rect x="5.75" y="9.5" width="4.5" height="4" rx="1" stroke={color} strokeWidth="1.4" />
    <path d="M4.25 6.5V8H11.75V6.5M8 8V9.5" stroke={color} strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const UndoIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M5.5 4L2.5 7L5.5 10" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M3 7H9.5C11.7 7 13.5 8.5 13.5 10.5C13.5 12 12.2 13 10.5 13H8" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const RedoIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M10.5 4L13.5 7L10.5 10" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M13 7H6.5C4.3 7 2.5 8.5 2.5 10.5C2.5 12 3.8 13 5.5 13H8" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const FocusTargetIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="5" stroke={color} strokeWidth="1.45" />
    <circle cx="8" cy="8" r="1.6" fill={color} />
  </svg>
);

export const MoreHorizontalIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="3.5" cy="8" r="1.25" fill={color} />
    <circle cx="8" cy="8" r="1.25" fill={color} />
    <circle cx="12.5" cy="8" r="1.25" fill={color} />
  </svg>
);

export const ChevronLeftIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M10 3.5L5.5 8L10 12.5" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ChevronRightIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M6 3.5L10.5 8L6 12.5" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const MinusIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3.5 8H12.5" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const PlusIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 3.5V12.5M3.5 8H12.5" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const CloseIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4.25 4.25L11.75 11.75M11.75 4.25L4.25 11.75" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const MaximizeIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M9.5 3H13V6.5M6.5 13H3V9.5M13 3L9.2 6.8M3 13L6.8 9.2" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const RestoreIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M9.5 6.5H13M9.5 6.5V3M6.5 9.5H3M6.5 9.5V13M13 3L9.5 6.5M3 13L6.5 9.5" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const CommentPinIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path
      d="M4 4.5C4 3.67 4.67 3 5.5 3H14.5C15.33 3 16 3.67 16 4.5V11.5C16 12.33 15.33 13 14.5 13H9L5 16.5V13H5.5C4.67 13 4 12.33 4 11.5V4.5Z"
      stroke={color}
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path d="M7.5 7H12.5M7.5 9.5H10.5" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const UnlockIcon: React.FC<IconProps> = ({ size = 13, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="4.5" y="9" width="11" height="8" rx="2" stroke={color} strokeWidth="1.7" />
    <path d="M7 9V6.5C7 4.84 8.34 3.5 10 3.5C11.3 3.5 12.4 4.32 12.82 5.46" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);
