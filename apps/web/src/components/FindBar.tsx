import type { KeyboardEvent } from "react";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { Button } from "./ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { cn } from "~/lib/utils";

interface FindBarProps {
  readonly label: string;
  readonly query: string;
  readonly countLabel: string;
  readonly noResults: boolean;
  readonly navigationDisabled: boolean;
  readonly focusRequestId: number;
  readonly onQueryChange: (query: string) => void;
  readonly onStep: (forward: boolean) => void;
  readonly onClose: () => void;
  readonly className?: string;
}

function focusQuery(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

export function FindBar({
  label,
  query,
  countLabel,
  noResults,
  navigationDisabled,
  focusRequestId,
  onQueryChange,
  onStep,
  onClose,
  className,
}: FindBarProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Enter" && event.target === event.currentTarget.querySelector("input")) {
      event.preventDefault();
      event.stopPropagation();
      onStep(!event.shiftKey);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <div
      className={cn(
        "pointer-events-auto absolute top-3 right-3 z-40 w-[min(22rem,calc(100%-1.5rem))]",
        className,
      )}
      onKeyDown={handleKeyDown}
    >
      <InputGroup variant="popover" size="lg" role="search" aria-label={label} className="w-full">
        <InputGroupInput
          key={focusRequestId}
          ref={focusQuery}
          type="search"
          size="sm"
          value={query}
          aria-label={label}
          placeholder={label}
          maxLength={200}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onQueryChange(event.target.value)}
        />
        <InputGroupAddon align="inline-end" inset="pill">
          <span
            aria-live="polite"
            className={cn(
              "min-w-10 text-center text-xs tabular-nums",
              noResults ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {countLabel}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={"Previous match"}
            disabled={navigationDisabled}
            onClick={() => onStep(false)}
          >
            <ChevronUpIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={"Next match"}
            disabled={navigationDisabled}
            onClick={() => onStep(true)}
          >
            <ChevronDownIcon />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={"Close find"} onClick={onClose}>
            <XIcon />
          </Button>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
