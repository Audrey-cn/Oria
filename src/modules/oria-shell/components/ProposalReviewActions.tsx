import { useRef, useState, useSyncExternalStore } from 'react';
import {
  proposalProceedLabel,
  recommendedProposalOption,
  type ProposalDecision,
} from '../../../shared/lib/proposal';
import { ProposalOptionPicker as SharedProposalOptionPicker } from '../../../shared/ui/ProposalReviewBar';
import type { OriaCoreProposalReview } from '../model/oriaCoreProposalPreview';

const emptySubscription = () => () => {};

function reviewOption(review?: OriaCoreProposalReview) {
  return (
    review?.options?.find((option) => option.id === review.optionId) ??
    recommendedProposalOption(review?.options)
  );
}

export function useOriaCoreProposalDecision(
  review: OriaCoreProposalReview | undefined,
  documentKey: string
) {
  const controls = review?.controls;
  const subscribe = controls?.subscribe ?? emptySubscription;
  const getStatus = () => controls?.resolvedStatus ?? review?.status ?? 'pending';
  const getDisabled = () => !!controls?.disabled;
  const status = useSyncExternalStore(subscribe, getStatus, getStatus);
  const controlsDisabled = useSyncExternalStore(subscribe, getDisabled, getDisabled);
  const active = !!controls && status === 'pending';
  const lock = useRef(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  async function decide(decision: ProposalDecision, comments?: string) {
    if (!controls || controls.disabled || lock.current || !active) return;
    lock.current = true;
    setSending(true);
    setFailure(null);
    try {
      await controls.submitDecision(
        decision,
        comments,
        reviewOption(review)?.id ?? review?.optionId
      );
    } finally {
      lock.current = false;
      setSending(false);
    }
  }

  function proceed() {
    void decide('approved').catch((cause: unknown) => {
      setFailure({
        key: documentKey,
        message: cause instanceof Error ? cause.message : String(cause),
      });
    });
  }

  return {
    active,
    disabled: controlsDisabled || sending,
    proceed,
    proceedLabel: (language: 'zh' | 'en') =>
      controls?.confirmLabel ??
      proposalProceedLabel(
        language,
        (review?.options?.length ?? 0) > 1 ? reviewOption(review) : undefined
      ),
    revise: (comments: string) => decide('rejected', comments),
    error: failure?.key === documentKey ? failure.message : null,
  };
}

export function ProposalOptionPicker({
  language,
  review,
}: {
  language: 'zh' | 'en';
  review?: OriaCoreProposalReview;
}) {
  if (!review) return null;
  return (
    <SharedProposalOptionPicker
      language={language}
      options={review.options}
      selectedOptionId={reviewOption(review)?.id}
      onSelect={review.selectOption}
    />
  );
}
