"use client";

// One step of the guest's journey, biggest gap first: how much of what guests say about it
// is low-rated, why, and in their words.
import { cn } from "cn";
import {
  formatRating,
  lowRatedPercent,
  quotesFor,
  type ReviewStory,
  type StorySlide,
} from "@/lib/story";
import {
  Bar,
  BigNumber,
  MUTED,
  Reveal,
  SlideLabel,
  SlidePanel,
  SlideQuote,
  STEP,
  TYPE,
} from "./story-slide-parts";

const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_5rem] gap-x-3";

// Brick for the biggest gap, fading to warm charcoal for the smallest.
function gapColor(rank: number, phaseCount: number): string {
  const towardOchre = phaseCount > 1 ? ((rank - 1) / (phaseCount - 1)) * 100 : 0;
  return `color-mix(in oklch, var(--story-gap-high), var(--story-gap-low) ${towardOchre}%)`;
}

export function StoryPhaseSlide({
  story,
  slide,
  active,
}: {
  story: ReviewStory;
  slide: Extract<StorySlide, { kind: "phase" }>;
  active: boolean;
}) {
  const { phase, rank } = slide;
  const phaseCount = story.content.phases.length;
  const quote = phase.pain_points.flatMap((f) => quotesFor(story, f))[0];
  // The big number is what the gaps are ranked by (rank_by_gap): how many 1–2 star
  // reviews mention this step. A share would let a small gap look worse than a big one.
  const mentions = `${phase.mentions} ${phase.mentions === 1 ? "mention" : "mentions"}`;
  const average =
    phase.average_rating === null ? "no ratings" : `avg ${formatRating(phase.average_rating)}`;
  const caption =
    phase.mentions === 0
      ? "No reviews mention this yet"
      : `of ${mentions} are 1–2 stars · ${average}`;

  return (
    <SlidePanel color={gapColor(rank, phaseCount)} active={active}>
      <div>
        <SlideLabel>
          Biggest gap · {rank} of {phaseCount}
        </SlideLabel>
        <h3 className={cn(TYPE.title, "mt-2")}>{phase.name}</h3>
      </div>
      <BigNumber
        value={phase.low_rated_mentions}
        format={(value) => String(Math.round(value))}
        caption={caption}
        spoken={`${phase.low_rated_mentions} ${caption}`}
        active={active}
      />
      <Reveal step={STEP.bars} className="flex flex-col gap-5">
        <p className={cn(TYPE.body, MUTED, "line-clamp-3")}>{phase.narration}</p>
        {phase.pain_points.length > 0 && (
          <div>
            <div className={ROW_GRID}>
              <span aria-hidden="true" />
              <span className={cn(TYPE.columnHead, MUTED, "text-right")}>1–2 stars</span>
            </div>
            <ul className="mt-2 flex flex-col gap-4">
              {phase.pain_points.map((point) => (
                <li key={point.label} className={cn(ROW_GRID, "items-baseline gap-y-2")}>
                  <span className={cn(TYPE.body, "font-medium break-words")}>{point.label}</span>
                  <span className={cn(TYPE.body, "text-right tabular-nums")}>
                    {point.low_rated_mentions} of {point.mentions}
                  </span>
                  <div className="col-start-1">
                    <Bar
                      share={(lowRatedPercent(point) ?? 0) / 100}
                      fillClassName="bg-story-paper"
                    />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Reveal>
      {quote && (
        <div className="mt-auto">
          <SlideQuote quote={quote} targetId={story.target_id} />
        </div>
      )}
    </SlidePanel>
  );
}
