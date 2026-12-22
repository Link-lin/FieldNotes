import type { Sky } from "@/shared/weather";
import {
  CloudIcon,
  FogIcon,
  PartlyCloudyIcon,
  RainIcon,
  SnowIcon,
  StormIcon,
  SunIcon,
} from "@/components/ui/Icon/icons";

const ICONS: Record<Sky, () => React.ReactNode> = {
  clear: SunIcon,
  partly: PartlyCloudyIcon,
  cloudy: CloudIcon,
  fog: FogIcon,
  rain: RainIcon,
  snow: SnowIcon,
  storm: StormIcon,
};

/** Beside words that say the same, so it is decoration. */
export function SkyIcon({ sky }: { sky: Sky }) {
  const Icon = ICONS[sky];
  return <Icon />;
}
