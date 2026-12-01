"use client";

// What guests praise: each finding's mentions as a bar against the most mentioned one, and
// the first quote of the most mentioned finding.
import { cn } from "cn";
import {
  formatAverage,
  formatRating,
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

// The label and its bar on the left, the two numbers in fixed columns on the right, so the
// column heads line up with every row.
const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_3.5rem_3.5rem] gap-x-3";

export function StoryKeepDoingSlide({
  story,
  slide,
  active,
}: {
  story: ReviewStory;
  slide: Extract<StorySlide, { kind: "keep-doing" }>;
  active: boolean;
}) {
  const { findings } = slide;
  const mostMentions = Math.max(...findings.map((f) => f.mentions), 1);
  const quote = findings.flatMap((f) => quotesFor(story, f))[0];

  // The most praised finding leads, as the slide's one big number.
  const top = findings[0];
  return (
    <SlidePanel color="var(--story-forest)" active={active}>
      <SlideLabel>Keep doing</SlideLabel>
      {top && (
        <BigNumber
          value={top.mentions}
          format={(value) => String(Math.round(value))}
          caption={`reviews praise “${top.label}”`}
          spoken={`${top.mentions} reviews praise ${top.label}`}
          active={active}
        />
      )}
      <Reveal step={STEP.bars}>
        <div className={ROW_GRID}>
          <span aria-hidden="true" />
          <span className={cn(TYPE.columnHead, MUTED, "text-right")}>Mentions</span>
          <span className={cn(TYPE.columnHead, MUTED, "text-right")}>Avg stars</span>
        </div>
        <ul className="mt-2 flex flex-col gap-4">
          {findings.map((finding) => (
            <li key={finding.label} className={cn(ROW_GRID, "items-baseline gap-y-2")}>
              <span className={cn(TYPE.body, "font-medium break-words")}>{finding.label}</span>
              <span className={cn(TYPE.body, "text-right tabular-nums")}>
                {finding.mentions}
                <span className="sr-only"> mentions</span>
              </span>
              <span className={cn(TYPE.body, "text-right tabular-nums")}>
                {finding.average_rating === null ? "–" : formatAverage(finding.average_rating)}
                <span className="sr-only">, {formatRating(finding.average_rating)}</span>
              </span>
              <div className="col-start-1">
                <Bar share={finding.mentions / mostMentions} fillClassName="bg-story-sage" />
              </div>
            </li>
          ))}
        </ul>
      </Reveal>
      {quote && (
        <div className="mt-auto">
          <SlideQuote quote={quote} targetId={story.target_id} />
        </div>
      )}
    </SlidePanel>
  );
}
