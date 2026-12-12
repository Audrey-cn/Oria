import type { ComponentProps } from 'react';
import { ChannelOriginBadge as SharedChannelOriginBadge } from '../../../shared/ui/ChannelOriginBadge';

type Props = Omit<ComponentProps<typeof SharedChannelOriginBadge>, 'channel'> & {
  channel: DaemonOriginChannel;
};

export function ChannelOriginBadge({ channel, ...props }: Props) {
  if (channel === 'desktop') return null;
  return <SharedChannelOriginBadge channel={channel} {...props} />;
}
