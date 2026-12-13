import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Ban,
  BookmarkCheck,
  CalendarClock,
  ChevronDown,
  Clock3,
  Eye,
  Repeat2,
} from "lucide-react";
import type { AnimeStatus } from "../core/types.js";
import { translate, type AppLocale } from "../i18n.js";

const WATCH_STATUSES: Array<{
  value: AnimeStatus;
  labelKey: string;
  className: string;
  Icon: typeof Eye;
}> = [
  { value: "WATCHING", labelKey: "statusWatching", className: "watching", Icon: Eye },
  { value: "COMPLETED", labelKey: "statusCompleted", className: "completed", Icon: BookmarkCheck },
  { value: "ON_HOLD", labelKey: "statusOnHold", className: "on-hold", Icon: Clock3 },
  { value: "DROPPED", labelKey: "statusDropped", className: "dropped", Icon: Ban },
  { value: "PLANNING", labelKey: "statusPlanning", className: "planning", Icon: CalendarClock },
  { value: "REWATCHING", labelKey: "statusRewatching", className: "rewatching", Icon: Repeat2 },
];

export function WatchStatusSelect({
  locale,
  value,
  disabled = false,
  onChange,
}: {
  locale: AppLocale;
  value: AnimeStatus;
  disabled?: boolean;
  onChange: (status: AnimeStatus) => void;
}) {
  const selected = WATCH_STATUSES.find((status) => status.value === value) ?? WATCH_STATUSES[0]!;
  const SelectedIcon = selected.Icon;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className={`watch-status-trigger ${selected.className}`}
          aria-label={translate(locale, "library", "watchStatus")}
          disabled={disabled}
        >
          <SelectedIcon size={17} strokeWidth={2.2} aria-hidden="true" />
          <span>{translate(locale, "library", selected.labelKey)}</span>
          <ChevronDown className="watch-status-chevron" size={15} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="watch-status-menu"
          align="start"
          sideOffset={7}
          collisionPadding={12}
        >
          {WATCH_STATUSES.map((status) => {
            const Icon = status.Icon;
            const active = status.value === value;
            return (
              <DropdownMenu.Item
                key={status.value}
                className={`watch-status-option ${status.className}${active ? " is-active" : ""}`}
                onSelect={() => onChange(status.value)}
              >
                <Icon size={17} strokeWidth={2} aria-hidden="true" />
                <span>{translate(locale, "library", status.labelKey)}</span>
                {active && <span className="watch-status-check" aria-hidden="true">✓</span>}
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
