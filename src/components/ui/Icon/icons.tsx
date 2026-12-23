import type { ReactNode } from "react";

const base = { fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round" } as const;
const makeIcon = (children: ReactNode, strokeWidth = 1.5, viewBox = "0 0 16 16") =>
  function IconSvg() {
    return (
      <svg viewBox={viewBox} strokeWidth={strokeWidth} {...base} aria-hidden="true">
        {children}
      </svg>
    );
  };

export const GlobeIcon = makeIcon(
  <>
    <circle cx="8" cy="8" r="6" />
    <path d="M2 8h12M8 2c1.8 1.7 2.7 3.7 2.7 6S9.8 12.3 8 14c-1.8-1.7-2.7-3.7-2.7-6S6.2 3.7 8 2z" />
  </>,
);
export const PlusIcon = makeIcon(<path d="M8 3v10M3 8h10" />, 1.8);
export const MinusIcon = makeIcon(<path d="M3 8h10" />, 1.8);
export const ResetIcon = makeIcon(<path d="M3 8a5 5 0 1 0 1.7-3.7M3 3v3h3" />);
export const CheckIcon = makeIcon(<path d="M3 8.5l3.2 3L13 4.5" />, 1.8);
export const SkipIcon = makeIcon(<path d="M3 3.5l6 4.5-6 4.5zM12.5 3.5v9" />);
export const EditIcon = makeIcon(<path d="M2.5 13.5l1-3.5L11 2.5 13.5 5 6 12.5zM9.5 4l2.5 2.5" />);
export const SwapIcon = makeIcon(<path d="M2.5 5h11L11 2.5M13.5 11h-11L5 13.5" />);
export const ShowIcon = makeIcon(<path d="M2.5 3.5h11v9h-11zM5 6.5h6M5 9.5h4" />);
export const SparkleIcon = makeIcon(<path d="M8 1.5l1.6 4.4L14 7.5l-4.4 1.6L8 13.5l-1.6-4.4L2 7.5l4.4-1.6L8 1.5z" />);
export const StarIcon = ({ filled = false }: { filled?: boolean }) => (
  <svg
    viewBox="0 0 16 16"
    fill={filled ? "currentColor" : "none"}
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8 1.6l1.95 3.95 4.35.63-3.15 3.07.74 4.34L8 11.54l-3.89 2.05.74-4.34L1.7 6.18l4.35-.63L8 1.6z" />
  </svg>
);
export const MailIcon = makeIcon(
  <>
    <rect x="2" y="3.5" width="12" height="9" rx="1.5" />
    <path d="M2.5 4.5L8 8.8l5.5-4.3" />
  </>,
);
export const TrashIcon = makeIcon(<path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.6 8.5h6.8l.6-8.5M6.7 7v4M9.3 7v4" />);
export const CopyIcon = makeIcon(
  <>
    <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
    <path d="M10.5 5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5H5" />
  </>,
);
export const ShareIcon = makeIcon(
  <>
    <circle cx="6" cy="5.5" r="2.5" />
    <path d="M1.5 13.5c.5-2.4 2.3-3.8 4.5-3.8s4 1.4 4.5 3.8M11.5 5v5M9 7.5h5" />
  </>,
);
export const DotsIcon = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <circle cx="3" cy="8" r="1.5" />
    <circle cx="8" cy="8" r="1.5" />
    <circle cx="13" cy="8" r="1.5" />
  </svg>
);
export const PinIcon = makeIcon(
  <>
    <path d="M8 14.5s5-4.3 5-8.3A5 5 0 0 0 3 6.2c0 4 5 8.3 5 8.3z" />
    <circle cx="8" cy="6.2" r="1.8" />
  </>,
);
export const WarnIcon = makeIcon(
  <>
    <path d="M8 2.5l6 10.5H2z" />
    <path d="M8 7v3M8 11.6v.01" />
  </>,
  1.6,
);
export const ClockIcon = makeIcon(
  <>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 4.5V8l2.2 1.5" />
  </>,
  1.6,
);
export const BedIcon = makeIcon(
  <>
    <path d="M2 12.5V5.5M14 12.5V8.5a2 2 0 0 0-2-2H6.5v6M2 10.5h12" />
    <circle cx="4.5" cy="7.5" r="1.2" />
  </>,
);
export const NoteIcon = makeIcon(
  <>
    <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
    <path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" />
  </>,
);
export const DownloadIcon = makeIcon(<path d="M8 2.5v7.5M5 7.5 8 10.5l3-3M2.5 12.5v1h11v-1" />);
export const CalendarIcon = makeIcon(
  <>
    <rect x="2" y="3" width="12" height="11" rx="1.5" />
    <path d="M5 1.8V4M11 1.8V4M2 6.5h12" />
  </>,
);
export const PrinterIcon = makeIcon(
  <>
    <path d="M4.5 6V2.5h7V6M4.5 11.5H3a1.5 1.5 0 0 1-1.5-1.5V7.5A1.5 1.5 0 0 1 3 6h10a1.5 1.5 0 0 1 1.5 1.5V10a1.5 1.5 0 0 1-1.5 1.5h-1.5" />
    <rect x="4.5" y="9.5" width="7" height="4" rx=".5" />
  </>,
);
export const ChevronDownIcon = makeIcon(<path d="M4 6l4 4 4-4" />, 1.6);
export const WifiOffIcon = makeIcon(
  <path d="M2 2l12 12M5.2 5.2a7.5 7.5 0 0 0-3.2 1.8M14 7a7.5 7.5 0 0 0-5.4-2.3M4.5 9.6a4.5 4.5 0 0 1 3.5-1.4M11.5 9.6a4.5 4.5 0 0 0-1-.7M8 12.6v.01" />,
);
export const PlaneIcon = makeIcon(<path d="M1 7h30M26 2l6 5-6 5" />, 1.4, "0 0 34 14");
export const StatusIcon = ({ status }: { status: "upcoming" | "ongoing" | "past" }) =>
  status === "upcoming" ? (
    <svg viewBox="0 0 10 10" aria-hidden="true">
      <circle cx="5" cy="5" r="4" fill="currentColor" />
    </svg>
  ) : status === "ongoing" ? (
    <svg viewBox="0 0 10 10" aria-hidden="true">
      <path d="M5 .5L9.5 5 5 9.5.5 5z" fill="currentColor" />
    </svg>
  ) : (
    <svg viewBox="0 0 10 10" aria-hidden="true">
      <circle cx="5" cy="5" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
/** Apple's mark, for the Continue with Apple button; it takes the button's text color. */
export const AppleIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
  </svg>
);
export const BackIcon = makeIcon(<path d="M10 3L5 8l5 5" />, 1.8);
export const ForwardIcon = makeIcon(<path d="M6 3l5 5-5 5" />, 1.8);
export const SearchIcon = makeIcon(<path d="M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.8 10.8L14 14" />);
export const ImageIcon = makeIcon(<path d="M2.5 3.5h11v9h-11zM2.5 11l3.5-3.5 3 3 2-2 2.5 2.5M10.5 6h.1" />);
export const InfoIcon = makeIcon(<path d="M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.5v3.5M8 5h.01" />);
export const MapIcon = makeIcon(<path d="M2 4l4-1.5 4 1.5 4-1.5V12l-4 1.5L6 12l-4 1.5zM6 2.5V12M10 4v9.5" />);

const CLOUD = "M4.5 11.5a2.8 2.8 0 01-.3-5.6 3.8 3.8 0 017.3.6 2.5 2.5 0 01-.2 5z";
const LOW_CLOUD = "M4.5 9.5a2.8 2.8 0 01-.3-5.6 3.8 3.8 0 017.3.6 2.5 2.5 0 01-.2 5z";

export const SunIcon = makeIcon(
  <>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5v1.75M8 12.75v1.75M1.5 8h1.75M12.75 8h1.75M3.4 3.4l1.25 1.25M11.35 11.35l1.25 1.25M12.6 3.4l-1.25 1.25M4.65 11.35L3.4 12.6" />
  </>,
);
export const PartlyCloudyIcon = makeIcon(
  <path d="M5 13a2.4 2.4 0 01-.2-4.8 3.2 3.2 0 016.2.5A2.2 2.2 0 0110.8 13zM5.2 6.2a2.8 2.8 0 015-1.7M10.5 1.5v1M14 5h-1M13 2.5l-.7.7" />,
);
export const CloudIcon = makeIcon(<path d={CLOUD} />);
export const FogIcon = makeIcon(<path d="M2.5 5.5h9M4.5 8h9M2.5 10.5h9" />);
export const RainIcon = makeIcon(<path d={`${LOW_CLOUD}M5.5 11.5l-.8 2.5M8.5 11.5l-.8 2.5M11.5 11.5l-.8 2.5`} />);
export const SnowIcon = makeIcon(<path d={`${LOW_CLOUD}M5 12h.01M8 13.5h.01M11 12h.01M6.5 14.5h.01M9.5 11.5h.01`} />);
export const StormIcon = makeIcon(<path d={`${LOW_CLOUD}M8.8 10.5l-2 2.5h2.4l-1.7 2`} />);
