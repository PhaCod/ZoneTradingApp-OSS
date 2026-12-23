import { useContext } from 'react';
import { Sparkles } from 'lucide-react';
import { Button, Tooltip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { AssistantWorkspaceContext } from '../assistant-workspace/context.ts';
import './assistant-button.css';

export function AssistantButton() {
  const { t } = useI18n();
  const state = useContext(AssistantWorkspaceContext);

  return (
    <Tooltip
      content={t('assistantTitle')}
      placement="bottom"
    >
      <Button
        variant="ghost"
        isIconOnly
        aria-label={t('assistantTitle')}
        aria-expanded={state.open}
        onPress={state.toggle}
        className="chart-assistant-trigger"
      >
        <Sparkles size={14} />
      </Button>
    </Tooltip>
  );
}
