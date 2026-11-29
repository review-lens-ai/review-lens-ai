"use client";

// The Review Story as in-app slides: one slide per item of storySlides(), in a carousel the
// user can swipe, step through with the buttons, or move with the arrow keys.
import { useEffect, useState } from "react";
import { cn } from "cn";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from "@/app/_components/ui/carousel";
import { storySlides, type ReviewStory, type StorySlide } from "@/lib/story";
import { StoryIntroSlide } from "./story-intro-slide";
import { StoryKeepDoingSlide } from "./story-keep-doing-slide";
import { StoryPhaseSlide } from "./story-phase-slide";

export function StorySlides({ story, targetName }: { story: ReviewStory; targetName: string }) {
  const slides = storySlides(story.content);
  const [api, setApi] = useState<CarouselApi>();
  const [current, setCurrent] = useState(0);

  // The progress bars follow the carousel, however it moved. Adapted from Calm UI's
  // dot-indicator carousel (MIT): github.com/akash3444/shadcn-ui-blocks, carousel-04.tsx.
  useEffect(() => {
    if (!api) return;
    const onSelect = () => setCurrent(api.selectedScrollSnap());
    onSelect();
    api.on("select", onSelect);
    // reInit: a new story (different slide count) re-reads the current slide too.
    api.on("reInit", onSelect);
    return () => {
      api.off("select", onSelect);
      api.off("reInit", onSelect);
    };
  }, [api]);

  return (
    <Carousel
      setApi={setApi}
      // One snap point per slide. With full-width slides this changes nothing in the browser,
      // but without layout (tests) Embla would otherwise merge every slide into one snap.
      opts={{ containScroll: false }}
      aria-label="Review Story"
      className="w-full max-w-[440px]"
    >
      <div role="group" aria-label="Slides" className="mb-3 flex gap-1">
        {slides.map((slide, index) => (
          <button
            key={index}
            type="button"
            aria-label={`Show slide ${index + 1}`}
            aria-current={index === current ? "step" : undefined}
            onClick={() => api?.scrollTo(index)}
            className="group flex-1 rounded-[2px] py-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span
              className={cn(
                "block h-[3px] rounded-[1px] transition-colors duration-300",
                index <= current
                  ? "bg-foreground"
                  : "bg-foreground/15 group-hover:bg-foreground/30",
              )}
            />
          </button>
        ))}
      </div>
      <CarouselContent>
        {slides.map((slide, index) => (
          // flex: every panel stretches to the tallest slide, so the deck keeps one height.
          <CarouselItem
            key={index}
            aria-label={`${index + 1} of ${slides.length}`}
            className="flex"
          >
            <Slide story={story} targetName={targetName} slide={slide} active={index === current} />
          </CarouselItem>
        ))}
      </CarouselContent>
      <div className="mt-4 flex items-center justify-between gap-4">
        <p aria-live="polite" className="text-[13px] text-muted-foreground tabular-nums">
          Slide {current + 1} of {slides.length}
        </p>
        <div className="flex gap-2">
          <CarouselPrevious className="static size-9 translate-y-0 rounded-md" />
          <CarouselNext className="static size-9 translate-y-0 rounded-md" />
        </div>
      </div>
    </Carousel>
  );
}

function Slide({
  story,
  targetName,
  slide,
  active,
}: {
  story: ReviewStory;
  targetName: string;
  slide: StorySlide;
  active: boolean;
}) {
  if (slide.kind === "intro") {
    return <StoryIntroSlide slide={slide} targetName={targetName} active={active} />;
  }
  if (slide.kind === "keep-doing") {
    return <StoryKeepDoingSlide story={story} slide={slide} active={active} />;
  }
  return <StoryPhaseSlide story={story} slide={slide} active={active} />;
}
