import { useEffect, useRef, useState } from 'react';

import { Button, Input, Progress, RadioGroup } from '../../../../shared/ui/index.ts';
import { errorMessage, hostCall, pickPath, runJob } from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';
import type { Mt5Instance } from '../../host/types.ts';
import { PanelSheet } from '../panel-sheet/PanelSheet.tsx';

/** Download/run an MT5 installer, detect the terminal and offer to add it. */
export function Mt5InstallSheet({
  onClose,
  onAdd,
}: {
  onClose: () => void;
  onAdd: (instance: Mt5Instance) => void;
}) {
  const { ht } = useHostText();
  const [name, setName] = useState('MT5');
  const [source, setSource] = useState('official');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState('');
  const [targetMode, setTargetMode] = useState('portable');
  const [target, setTarget] = useState('');
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState('');
  const [found, setFound] = useState<string[]>([]);
  const [selected, setSelected] = useState('');
  const [running, setRunning] = useState(false);
  const [scanned, setScanned] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const defaultTarget = (forName: string, withUrl = false) =>
    void hostCall<{ target: string; url: string }>('install_defaults', {
      name: forName,
    }).then(
      (value) => {
        setTarget(value.target);
        if (withUrl) {
          setUrl(value.url);
        }
      },
      () => undefined,
    );

  useEffect(() => {
    defaultTarget('MT5', true);

    return () => abort.current?.abort();
  }, []);

  const show = (paths: string[]) => {
    setFound(paths);
    setSelected(paths[0] ?? '');
    setStatus(
      paths.length
        ? ht('mt5.install.detected', { count: paths.length })
        : ht('mt5.install.target_missing', { target }),
    );
  };

  const start = async () => {
    setRunning(true);
    setProgress(0);
    setFound([]);
    abort.current = new AbortController();
    try {
      const result = await runJob<{ found: string[] }>(
        'install_start',
        { source, url, file, target },
        (job) => {
          if (job.progress !== null) {
            setProgress(job.progress);
          }
          if (job.status) {
            setStatus(ht.message(job.status));
          }
          setScanned(true);
        },
        abort.current.signal,
      );
      setProgress(100);
      show(result.found);
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));
    } finally {
      setRunning(false);
    }
  };

  const rescan = async () => {
    try {
      show((await hostCall<{ found: string[] }>('install_rescan')).found);
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));
    }
  };

  const add = async () => {
    if (!selected) {
      return;
    }
    try {
      onAdd(await hostCall<Mt5Instance>('mt5_new', { name, terminalPath: selected }));
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));
    }
  };

  const runPortable = () =>
    void hostCall('mt5_open_terminal', { path: selected, portable: true }).catch(
      (error: unknown) => setStatus(ht.message(errorMessage(error))),
    );

  return (
    <PanelSheet
      title={ht('mt5.install.title')}
      closeLabel={ht('button.close')}
      onClose={onClose}
      wide
      footer={
        <>
          <Button
            size="sm"
            variant="primary"
            isDisabled={running}
            onPress={() => void start()}
          >
            {ht('mt5.install.start')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={!selected}
            onPress={() => void add()}
          >
            {ht('mt5.install.add')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={!selected}
            onPress={runPortable}
          >
            {ht('mt5.install.run_portable')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={!scanned || running}
            onPress={() => void rescan()}
          >
            {ht('mt5.install.rescan')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={onClose}
          >
            {ht('button.close')}
          </Button>
        </>
      }
    >
      <Input
        label={ht('mt5.field.name')}
        value={name}
        onChange={(value) => {
          setName(value);
          if (targetMode === 'portable') {
            defaultTarget(value);
          }
        }}
      />
      <RadioGroup
        label={ht('mt5.install.source')}
        value={source}
        onChange={setSource}
        options={[
          { value: 'official', label: ht('mt5.install.official') },
          { value: 'url', label: ht('mt5.install.url') },
          { value: 'file', label: ht('mt5.install.file') },
        ]}
      />
      {source === 'url' && (
        <Input
          label={ht('mt5.install.url')}
          value={url}
          onChange={setUrl}
        />
      )}
      {source === 'file' && (
        <div className="app-panel__inline">
          <Input
            label={ht('mt5.install.file')}
            value={file}
            onChange={setFile}
            className="app-panel__grow"
          />
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              void pickPath('open', { types: ['*.exe (*.exe)'] }).then(
                (path) => path && setFile(path),
              )
            }
          >
            {ht('mt5.button.browse')}
          </Button>
        </div>
      )}
      <RadioGroup
        label={ht('mt5.install.target')}
        value={targetMode}
        onChange={(mode) => {
          setTargetMode(mode);
          if (mode === 'portable') {
            defaultTarget(name);
          }
        }}
        options={[
          { value: 'portable', label: ht('mt5.install.target_portable') },
          { value: 'custom', label: ht('mt5.install.target_custom') },
        ]}
      />
      <div className="app-panel__inline">
        <Input
          label={ht('mt5.install.target')}
          value={target}
          onChange={(value) => {
            setTarget(value);
            setTargetMode('custom');
          }}
          className="app-panel__grow"
        />
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            void pickPath('folder').then((path) => {
              if (path) {
                setTarget(path);
                setTargetMode('custom');
              }
            })
          }
        >
          {ht('mt5.button.browse')}
        </Button>
      </div>
      <p className="app-panel__muted">{ht('mt5.install.note')}</p>
      <Progress
        label={ht('mt5.install.title')}
        value={progress}
      />
      {status && <p className="app-panel__text">{status}</p>}
      {found.length > 0 && (
        <RadioGroup
          label={ht('host.found_terminals')}
          value={selected}
          onChange={setSelected}
          options={found.map((path) => ({ value: path, label: path }))}
        />
      )}
    </PanelSheet>
  );
}
