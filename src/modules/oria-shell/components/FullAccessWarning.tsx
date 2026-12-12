import { useContext, type ComponentProps } from 'react';
import { BotSurfaceVisibleContext } from '../../bot-shell';
import { FullAccessNotice } from '../../../shared/ui/FullAccessNotice';

export function FullAccessWarning(props: Omit<ComponentProps<typeof FullAccessNotice>, 'visible'>) {
  const visible = useContext(BotSurfaceVisibleContext);
  return <FullAccessNotice {...props} visible={visible} />;
}
