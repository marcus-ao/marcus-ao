'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FeedbackButton, toFeedbackState } from '@/components/ui/feedback-button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { copyText } from '@/lib/utils/clipboard';
import SocialIcon from './SocialIcon';

type EmailButtonProps = {
  email: string;
  icon: string;
  name: string;
};

const labels = {
  copying: 'Copying…',
  copied: 'Copied',
  copyFailed: 'Copy failed',
  copyFailedFeedback: 'Copy failed. Select the address and copy it manually.',
  copiedFeedback: 'Copied to clipboard.',
  close: 'Close',
  copyEmail: 'Copy email',
  title: 'My Email Address',
  subtitle: 'Feel free to reach out anytime.',
};

export default function EmailButton({ email, icon, name }: EmailButtonProps) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'idle' | 'pending' | 'text' | 'failed'>('idle');
  const [hasInteracted, setHasInteracted] = useState(false);
  const dialogId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const requestRef = useRef(0);

  // 系统剪贴板写入无法强制撤销，关闭或卸载后忽略旧结果。
  useLayoutEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (status !== 'text') return;
    const timeout = window.setTimeout(() => setStatus('idle'), 2000);
    return () => window.clearTimeout(timeout);
  }, [status]);

  function close() {
    requestRef.current += 1;
    setStatus('idle');
    setHasInteracted(false);
    setOpen(false);
  }

  async function copy() {
    if (status === 'pending') return;
    const current = ++requestRef.current;
    setHasInteracted(true);
    setStatus('pending');
    const result = await copyText(email);
    if (current === requestRef.current) setStatus(result);
  }

  const copied = status === 'text';
  const failed = status === 'failed';
  const pending = status === 'pending';
  const buttonState = pending ? 'pending' : copied ? 'copied' : failed ? 'failed' : 'idle';
  const feedbackState = toFeedbackState(buttonState);

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="social-link mx-2.5 inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center border-0 bg-transparent p-0 no-underline compact:mx-2 narrow:mx-1.5"
        title={name}
        aria-label={name}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => setOpen(true)}
      >
        <SocialIcon src={icon} />
      </button>

      <Dialog
        open={open}
        onOpenChange={nextOpen => {
          if (!nextOpen) close();
          else setOpen(true);
        }}
      >
        <DialogContent
          id={dialogId}
          className="max-w-[500px] max-h-[min(calc(100dvh-30px),560px)] overflow-y-auto p-7 compact:p-6 narrow:p-5"
          onOpenAutoFocus={event => {
            event.preventDefault();
            copyButtonRef.current?.focus();
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            triggerRef.current?.focus();
          }}
        >
          <DialogHeader className="flex-row items-center gap-3.5 space-y-0 narrow:gap-3">
            <span
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary"
              aria-hidden="true"
            >
              <Mail className="size-[22px]" />
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-[1.05rem] leading-tight">
                {labels.title}
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-sm leading-snug">
                {labels.subtitle}
              </DialogDescription>
            </div>
          </DialogHeader>

          <div className="flex items-center justify-center rounded-xl border border-border bg-[var(--email-address-bg)] px-4 py-3 transition-colors duration-200 hover:border-primary/55 focus-within:border-primary/55">
            {failed ? (
              <input
                data-slot="email-address-input"
                className="block w-full min-w-0 flex-1 border-0 bg-transparent text-center font-sans text-[clamp(0.82rem,3.6vw,1rem)] font-semibold leading-snug text-foreground outline-none select-all"
                aria-label="Email address"
                value={email}
                readOnly
                onFocus={event => event.currentTarget.select()}
              />
            ) : (
              <span className="block min-w-0 flex-1 text-center font-sans text-[clamp(0.82rem,3.6vw,1rem)] font-semibold leading-snug text-foreground wrap-anywhere select-all">
                {email}
              </span>
            )}
          </div>

          <DialogFooter className="mt-1">
            <FeedbackButton
              type="button"
              ref={copyButtonRef}
              data-slot="email-copy-button"
              data-state={buttonState}
              state={feedbackState}
              surface="tinted"
              iconPreset="copy"
              animateLabel={hasInteracted}
              className="h-auto flex-1 rounded-[11px] px-4 py-2.5 text-[0.95rem] narrow:w-full"
              onClick={copy}
            >
              {pending
                ? labels.copying
                : copied
                  ? labels.copied
                  : failed
                    ? labels.copyFailed
                    : labels.copyEmail}
            </FeedbackButton>
            <Button
              type="button"
              variant="outline"
              className="h-auto rounded-[11px] px-5 py-2.5 text-[0.95rem] font-semibold text-muted-foreground hover:text-foreground narrow:w-full"
              onClick={close}
            >
              {labels.close}
            </Button>
          </DialogFooter>

          <p
            className={failed ? 'm-0 text-sm leading-snug text-foreground' : 'sr-only'}
            role="status"
            aria-atomic="true"
          >
            {copied ? labels.copiedFeedback : failed ? labels.copyFailedFeedback : ''}
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
