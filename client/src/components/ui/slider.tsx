import type { ComponentProps } from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";

import { cn } from "@/lib/utils";

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  ...props
}: ComponentProps<typeof SliderPrimitive.Root>) {
  // Calculate values during rendering - React Compiler handles memoization
  const _values = Array.isArray(value)
    ? value
    : Array.isArray(defaultValue)
      ? defaultValue
      : [min, max];

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      className={cn(
        // Room for the track's hover thickness, so hovering moves nothing.
        "data-[orientation=horizontal]:min-h-2.5 data-[orientation=vertical]:min-w-2.5 md:data-[orientation=horizontal]:min-h-2 md:data-[orientation=vertical]:min-w-2",
        "group relative flex w-full touch-none items-center select-none data-[disabled]:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-44 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col",
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className={cn(
          "bg-muted relative grow overflow-hidden rounded-full transition-all duration-150",
          "data-[orientation=horizontal]:h-2.5 data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-2.5",
          "md:data-[orientation=horizontal]:h-1.5 md:data-[orientation=vertical]:w-1.5",
          "group-hover:data-[orientation=horizontal]:h-2.5 group-hover:data-[orientation=vertical]:w-2.5",
          "md:group-hover:data-[orientation=horizontal]:h-2 md:group-hover:data-[orientation=vertical]:w-2",
        )}
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className={cn(
            "bg-primary absolute data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full",
          )}
        />
      </SliderPrimitive.Track>
      {Array.from({ length: _values.length }, (_, index) => (
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          key={index}
          aria-label={props["aria-label"]}
          className={cn(
            "block size-5 md:size-4 shrink-0 rounded-full border border-primary bg-white shadow-sm",
            "transition-all duration-150",
            "opacity-100 md:opacity-0 md:group-hover:opacity-100",
            "ring-ring/50 hover:ring-4 hover:scale-110",
            "focus-visible:ring-4 focus-visible:outline-hidden focus-visible:opacity-100",
            "disabled:pointer-events-none disabled:opacity-50",
          )}
        />
      ))}
    </SliderPrimitive.Root>
  );
}

export { Slider };
