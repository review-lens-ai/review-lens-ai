"use client";

// What every Review Story slide is built from: the panel, the type scale, the staged
// entrance, the count-up number, the bars and the quote. Keeping them here makes the three
// slide designs read as one deck.
import { useEffect, type CSSProperties, type ReactNode } from "react";
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type Variants,
} from "motion/react";
import { ExternalLinkIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "cn";
import { formatStars, type StoryQuote } from "@/lib/story";

// The type scale: 11 / 13 / 15 / 20 / 28 px, and one display size for the slide's number.
export const TYPE = {
  // Sentence case, in the full text color, so it reads on every panel.
  label: "text-[13px] leading-5 font-semibold tracking-[0.01em]",
  columnHead: "text-[11px] leading-4 font-medium",
  small: "text-[13px] leading-5",
  body: "text-[15px] leading-6",
  quote: "text-xl leading-[1.35] italic",
  title: "text-[28px] leading-[1.1] font-semibold tracking-[-0.02em] text-balance",
  // Sized by the panel's width (cqw), so the number fills a phone panel and a wide one alike.
  display:
    "text-[clamp(5.5rem,34cqw,9rem)] leading-[0.8] font-extrabold tracking-[-0.06em] tabular-nums",
};

// Muted text on a panel: 72% of the paper color keeps 4.9:1 contrast or more (globals.css).
export const MUTED = "text-story-paper/72";

// The entrance, in steps: label, then the number, then the bars, then the quote.
export const STEP = { label: 0, number: 1, bars: 2, quote: 3 } as const;
const STEP_SECONDS = 0.1;
const EASE_OUT = [0.22, 1, 0.36, 1] as const;

function stepDelay(step: number): number {
  return 0.05 + step * STEP_SECONDS;
}

// The slide's panel. `color` is a CSS color (a --story-* token, or a mix of two).
export function SlidePanel({
  color,
  active,
  children,
}: {
  color: string;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <motion.div
      initial="hidden"
      animate={active ? "shown" : "hidden"}
      style={{ "--panel": color } as CSSProperties}
      className="story-panel @container flex aspect-[4/5] w-full flex-col gap-6 rounded-[20px] p-6 text-story-paper sm:p-8"
    >
      {children}
    </motion.div>
  );
}

// Fades in and rises 12px at its step. Leaving the slide hides it at once, so coming back
// plays the entrance again. Under reduced motion it is simply there.
export function Reveal({
  step,
  className,
  children,
}: {
  step: number;
  className?: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  const variants: Variants = {
    hidden: reduce ? { opacity: 1, y: 0 } : { opacity: 0, y: 12, transition: { duration: 0 } },
    shown: {
      opacity: 1,
      y: 0,
      transition: reduce
        ? { duration: 0 }
        : { duration: 0.45, ease: EASE_OUT, delay: stepDelay(step) },
    },
  };
  return (
    <motion.div variants={variants} className={className}>
      {children}
    </motion.div>
  );
}

// The slide's label is never animated: it says what the slide is, so it is always there.
export function SlideLabel({ children }: { children: ReactNode }) {
  return <p className={TYPE.label}>{children}</p>;
}

// The slide's one big number. It counts up from 0 when the slide opens, except under
// reduced motion. Screen readers get `spoken` instead of the moving digits.
export function BigNumber({
  value,
  format,
  unit,
  caption,
  spoken,
  active,
}: {
  value: number | null;
  format: (value: number) => string;
  unit?: string;
  caption: string;
  spoken: string;
  active: boolean;
}) {
  return (
    <Reveal step={STEP.number}>
      <p>
        <span aria-hidden="true" className="flex items-start">
          <span className={TYPE.display}>
            {value === null ? "–" : <CountUp value={value} format={format} active={active} />}
          </span>
          {unit && value !== null && (
            <span className={cn(TYPE.title, MUTED, "mt-1 ml-1 font-bold")}>{unit}</span>
          )}
        </span>
        <span aria-hidden="true" className={cn(TYPE.small, MUTED, "mt-3 block")}>
          {caption}
        </span>
        <span className="sr-only">{spoken}</span>
      </p>
    </Reveal>
  );
}

function CountUp({
  value,
  format,
  active,
}: {
  value: number;
  format: (value: number) => string;
  active: boolean;
}) {
  const reduce = useReducedMotion();
  const shown = useMotionValue(reduce ? value : 0);
  const text = useTransform(shown, format);

  useEffect(() => {
    if (reduce) {
      shown.set(value);
      return;
    }
    if (!active) {
      shown.set(0);
      return;
    }
    const controls = animate(shown, value, {
      duration: 0.9,
      ease: EASE_OUT,
      delay: stepDelay(STEP.number),
    });
    return () => controls.stop();
  }, [active, reduce, shown, value]);

  return <motion.span>{text}</motion.span>;
}

// A thin bar on the panel's shared grid: a faint track, filled to `share` (0 to 1). The
// fill grows from the left at the bars step.
export function Bar({ share, fillClassName }: { share: number; fillClassName: string }) {
  const reduce = useReducedMotion();
  const variants: Variants = {
    hidden: reduce ? { scaleX: 1 } : { scaleX: 0, transition: { duration: 0 } },
    shown: {
      scaleX: 1,
      transition: reduce
        ? { duration: 0 }
        : { duration: 0.6, ease: EASE_OUT, delay: stepDelay(STEP.bars) + 0.05 },
    },
  };
  return (
    <div aria-hidden="true" className="h-1.5 rounded-[1px] bg-story-paper/15">
      <motion.div
        variants={variants}
        style={{ width: `${Math.min(Math.max(share, 0), 1) * 100}%` }}
        className={cn("h-full origin-left rounded-[1px]", fillClassName)}
      />
    </div>
  );
}

// One review's words, set large. Long reviews are cut at three lines, so the slide's
// number stays its main element; "Open in Reviews" opens the whole review, highlighted
// in the Reviews tab (the same ?review= link as a Q&A source). It opens in a new tab,
// so the slide the user is on stays where it is.
export function SlideQuote({ quote, targetId }: { quote: StoryQuote; targetId: string }) {
  return (
    <Reveal step={STEP.quote}>
      <figure>
        <blockquote className={cn(TYPE.quote, "line-clamp-3 text-pretty")}>
          “{quote.review_text}”
        </blockquote>
        <figcaption className={cn(TYPE.small, MUTED, "mt-2 flex items-center gap-3")}>
          {formatStars(quote.rating)}
          <Link
            href={`/targets/${targetId}?review=${quote.id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 font-medium text-story-paper underline underline-offset-2 hover:no-underline"
          >
            Open in Reviews
            <ExternalLinkIcon className="size-3" aria-hidden="true" />
          </Link>
        </figcaption>
      </figure>
    </Reveal>
  );
}
