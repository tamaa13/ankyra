"use client";
// The pieces the sign-in modal is made of, shared by its three bodies (SignInModal.tsx for the practice build and the
// build with no sign-in service, SignInPrivy.tsx for the deployed build). Ink only, square corners.
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "@/lib/cx";

/** what every body is given by the modal */
export type BodyProps = {
  /** the id the dialog is labelled by: goes on the title */
  titleId: string;
  /** something to say at the top when the modal opened by itself (Google came back with a problem) */
  notice: string | null;
  /** the page's address carries ?testwallet=1 (scripted runs): show the test-wallet button */
  offerTestWallet: boolean;
  onClose: () => void;
};

export function Title({ id }: { id: string }) {
  return (
    <h2
      id={id}
      className="font-display text-[clamp(1.75rem,1.5rem+1vw,2.1rem)] font-normal leading-[1.1] tracking-[-0.012em] text-fg"
    >
      Sign in
    </h2>
  );
}

export function Lede({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-[15px] leading-snug text-fg-2">{children}</p>;
}

/** a full-width boxed choice: Google, a wallet */
export function Box({ className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        "flex h-13 w-full items-center justify-center gap-3 border border-rule-strong px-4 text-[15px] font-medium tracking-[-0.01em] text-fg transition-colors duration-200 ease-out enabled:hover:border-fg enabled:active:bg-press disabled:opacity-50",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** the main action of a step: a block of ink */
export function Solid({ className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={cx(
        "flex h-13 w-full items-center justify-center bg-fg px-4 text-[15px] font-medium tracking-[-0.01em] text-bg transition-colors duration-200 ease-out enabled:hover:bg-fg/85 enabled:active:bg-fg/75 disabled:opacity-50",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** a quiet action in words: "Not now", "Use another email" */
export function Quiet({ className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        "ulink text-[14px] text-fg-2 transition-colors duration-150 ease-out enabled:hover:text-fg disabled:opacity-50",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Field({
  id,
  label,
  className,
  inputRef,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { id: string; label: string; inputRef?: Ref<HTMLInputElement> }) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-[14px] font-medium text-fg">
        {label}
      </label>
      <input
        id={id}
        ref={inputRef}
        {...rest}
        className={cx(
          "h-13 w-full border border-rule-strong bg-raised px-4 text-[16px] text-fg placeholder:text-fg-3 focus:border-fg focus:outline-none disabled:opacity-60",
          className,
        )}
      />
    </div>
  );
}

/** the line between two ways of signing in */
export function Or() {
  return (
    <div role="separator" className="my-5 flex items-center gap-4 text-[13px] text-fg-2">
      <span aria-hidden className="h-px flex-1 bg-rule" />
      or
      <span aria-hidden className="h-px flex-1 bg-rule" />
    </div>
  );
}

/** what went wrong, in plain words, read out when it appears */
export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="flex items-baseline gap-2.5 text-[14px] leading-snug text-fg">
      <span aria-hidden className="size-[7px] shrink-0 translate-y-[-1px] border-[1.5px] border-fg" />
      <span>{children}</span>
    </p>
  );
}

export function NotNow({ onClose }: { onClose: () => void }) {
  return (
    <div className="mt-6 flex justify-center">
      <Quiet onClick={onClose}>Not now</Quiet>
    </div>
  );
}

export function Small({ children }: { children: ReactNode }) {
  return <p className="mt-6 border-t border-rule pt-4 text-[13px] leading-snug text-fg-2">{children}</p>;
}

/** Google's letter, in ink */
export function GoogleMark() {
  return (
    <svg aria-hidden viewBox="0 0 48 48" className="size-[18px] shrink-0" fill="currentColor">
      <path d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z" />
    </svg>
  );
}
