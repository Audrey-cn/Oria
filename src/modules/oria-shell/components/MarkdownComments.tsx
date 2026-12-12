import type { ComponentProps } from 'react';
import { MarkdownRenderer } from '../../chat-shell';
import { CommentableMarkdown as SharedCommentableMarkdown } from '../../../shared/ui/CommentableMarkdown';

export function CommentableMarkdown({
  documentKey,
  comments,
  enabled,
  language,
  ...props
}: Omit<ComponentProps<typeof MarkdownRenderer>, 'language' | 'components' | 'wrapComponents'> &
  Pick<
    ComponentProps<typeof SharedCommentableMarkdown>,
    'documentKey' | 'comments' | 'enabled' | 'language'
  >) {
  return (
    <SharedCommentableMarkdown
      documentKey={documentKey}
      language={language}
      content={props.content}
      comments={comments}
      enabled={enabled}
      render={(wrapComponents) => (
        <MarkdownRenderer {...props} language={language} wrapComponents={wrapComponents} />
      )}
    />
  );
}
