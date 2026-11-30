"use client";

// The first slide: where the reviews come from, the average rating, and the story's headline.
import { cn } from "cn";
import { formatAverage, formatRating, type StorySlide } from "@/lib/story";
import { BigNumber, MUTED, Reveal, SlideLabel, SlidePanel, STEP, TYPE } from "./story-slide-parts";

export function StoryIntroSlide({
  slide,
  targetName,
  active,
}: {
  slide: Extract<StorySlide, { kind: "intro" }>;
  targetName: string;
  active: boolean;
}) {
  const { reviewCount, averageRating } = slide;
  return (
    <SlidePanel color="var(--story-ink)" active={active}>
      <div>
        <SlideLabel>{targetName}</SlideLabel>
        <p className={cn(TYPE.small, MUTED, "mt-1")}>
          from {reviewCount} Google {reviewCount === 1 ? "review" : "reviews"}
        </p>
      </div>
      <div className="mt-4">
        <BigNumber
          value={averageRating}
          format={formatAverage}
          caption={averageRating === null ? "No ratings yet" : "Average stars, out of 5"}
          spoken={`Average ${formatRating(averageRating)}`}
          active={active}
        />
      </div>
      <Reveal step={STEP.bars} className="mt-auto flex flex-col gap-3">
        <h3 className={TYPE.title}>{slide.headline}</h3>
        <p className={cn(TYPE.body, MUTED)}>{slide.summary}</p>
      </Reveal>
    </SlidePanel>
  );
}
