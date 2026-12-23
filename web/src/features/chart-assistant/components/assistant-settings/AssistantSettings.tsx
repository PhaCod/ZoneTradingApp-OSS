import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  SkeletonBlock,
  Tooltip,
} from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useAssistantConnection } from '../../model/connections.ts';
import { discoverModels } from '../../model/model-discovery.ts';
import { assistantError } from '../../model/errors.ts';
import { modelName, normalizeModels } from '../../model/models.ts';
import type { Provider } from '../../model/types.ts';
import { ModelPicker } from '../model-picker/ModelPicker.tsx';
import './assistant-settings.css';

export function AssistantSettings() {
  const { t } = useI18n();
  const state = useAssistantConnection();
  const { provider, saveModels } = state;
  const connection = state.connections[provider];
  const catalog = state.catalogs[provider];
  const [refresh, setRefresh] = useState(0);
  const [status, setStatus] = useState<{ key: string; busy: boolean; error?: unknown }>({
    key: '',
    busy: false,
  });
  const modelStatuses = state.modelStatuses[provider] ?? {};
  const verifiedIds = Object.keys(modelStatuses).filter(
    (id) => modelStatuses[id] === 'verified',
  );
  const listed = catalog?.apiKey === connection.apiKey ? catalog.models : [];
  const models = [
    ...new Map(
      [...verifiedIds.map((id) => ({ id, name: modelName(id) })), ...listed].map(
        (model) => [model.id, model],
      ),
    ).values(),
  ].filter((model) => modelStatuses[model.id] !== 'unavailable');
  const busy = status.key === connection.apiKey && status.busy;
  const error =
    status.key === connection.apiKey && status.error
      ? assistantError(status.error, t)
      : '';
  const moreRequest = useRef<AbortController | null>(null);
  useEffect(() => () => moreRequest.current?.abort(), [provider, connection.apiKey]);

  useEffect(() => {
    const apiKey = connection.apiKey;
    if (!apiKey.trim() || catalog?.apiKey === apiKey) {
      return;
    }
    const abort = new AbortController();
    // Typing a key must not issue a request for every keystroke.
    const timer = setTimeout(() => {
      setStatus({ key: apiKey, busy: true, error: '' });
      void discoverModels(provider, apiKey, abort.signal)
        .then((result) => {
          if (!abort.signal.aborted) {
            saveModels(provider, {
              apiKey,
              models: normalizeModels(result),
              truncated: result.truncated ?? false,
              nextCursor: result.nextCursor,
            });
            setStatus({ key: apiKey, busy: false, error: '' });
          }
        })
        .catch((cause: unknown) => {
          if (!abort.signal.aborted) {
            setStatus({
              key: apiKey,
              busy: false,
              error: cause,
            });
          }
        });
    }, 700);

    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [provider, connection.apiKey, catalog, saveModels, refresh]);

  const loadMore = async () => {
    if (!catalog?.nextCursor || busy) {
      return;
    }
    const apiKey = connection.apiKey;
    const abort = new AbortController();
    moreRequest.current?.abort();
    moreRequest.current = abort;
    setStatus({ key: apiKey, busy: true });
    try {
      const result = await discoverModels(
        provider,
        apiKey,
        abort.signal,
        catalog.nextCursor,
      );
      if (!abort.signal.aborted) {
        saveModels(
          provider,
          {
            apiKey,
            models: normalizeModels(result),
            truncated: result.truncated ?? false,
            nextCursor: result.nextCursor,
          },
          true,
        );
        setStatus({ key: apiKey, busy: false });
      }
    } catch (cause) {
      if (!abort.signal.aborted) {
        setStatus({ key: apiKey, busy: false, error: cause });
      }
    }
  };

  return (
    <section
      className="assistant-settings"
      aria-label={t('assistantConnection')}
    >
      <div className="assistant-settings__heading">
        <strong>{t('assistantConnectTitle')}</strong>
        <span>{t('assistantAutoModels')}</span>
      </div>
      <Select
        label={t('assistantProvider')}
        value={provider}
        options={[
          { value: 'claude', label: 'Claude' },
          { value: 'gemini', label: 'Gemini' },
          { value: 'openai', label: 'OpenAI' },
        ]}
        onChange={(value) => state.select(value as Provider)}
      />
      <Input
        label={t('assistantApiKey')}
        type="password"
        autoComplete="off"
        value={connection.apiKey}
        onChange={(apiKey) => state.update(provider, { apiKey: apiKey.trim() })}
        placeholder={t('assistantKeyPlaceholder')}
      />
      <div className="assistant-settings__model">
        {models.length ? (
          <ModelPicker
            models={models}
            value={connection.model}
            verifiedIds={verifiedIds}
            onChange={(model) => state.update(provider, { model })}
          />
        ) : (
          <div
            className="assistant-settings__placeholder"
            role="status"
          >
            {busy ? (
              <>
                <SkeletonBlock height={30} />
                <span>{t('assistantLoadingModels')}</span>
              </>
            ) : (
              t(connection.apiKey ? 'assistantAutoModels' : 'assistantModelsNeedKey')
            )}
          </div>
        )}
        <Tooltip content={t('assistantLoadModels')}>
          <Button
            variant="ghost"
            isIconOnly
            aria-label={t('assistantLoadModels')}
            isDisabled={busy || !connection.apiKey}
            onPress={() => {
              state.clearModels(provider);
              setRefresh((value) => value + 1);
            }}
          >
            {busy ? (
              <LoaderCircle
                size={14}
                className="assistant-settings__spin"
              />
            ) : (
              <RefreshCw size={14} />
            )}
          </Button>
        </Tooltip>
      </div>
      {catalog?.nextCursor && (
        <Button
          variant="ghost"
          isDisabled={busy}
          onPress={() => void loadMore()}
        >
          {t(busy ? 'assistantLoadingModels' : 'assistantMoreModels')}
        </Button>
      )}
      {catalog && <p>{t('assistantModelAccessHint')}</p>}
      {catalog?.truncated && <p>{t('assistantModelsTruncated')}</p>}
      {catalog && !models.length && <p>{t('assistantNoModels')}</p>}
      {error && <p role="alert">{error}</p>}
      <details className="assistant-settings__advanced">
        <summary>{t('assistantManualModel')}</summary>
        <Input
          label={t('assistantModel')}
          value={connection.model}
          onChange={(model) => state.update(provider, { model })}
          placeholder={t('assistantModelPlaceholder')}
        />
      </details>
      <p className="assistant-settings__privacy">
        <ShieldCheck size={13} />
        {t('assistantKeyPrivacy')}
      </p>
    </section>
  );
}
