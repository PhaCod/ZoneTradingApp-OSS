import {
  Download,
  KeyRound,
  Lock,
  ShieldCheck,
  ShieldOff,
  Unlock,
  Upload,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';

import {
  Alert,
  Button,
  Chip,
  FileButton,
  Input,
  Modal,
  TextArea,
} from '../../shared/ui/index.ts';
import {
  exportVaultBackup,
  importVaultBackup,
  lockVault,
  setupVaultPin,
  unlockVault,
} from './api.ts';
import type { VaultStatus } from './types.ts';

function triggerZtvaultDownload(backupBase64: string): void {
  const bytes = Uint8Array.from(atob(backupBase64), (ch) => ch.charCodeAt(0));
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().slice(0, 10);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `zonetrading-vault-${stamp}.ztvault`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

interface VaultStatusBarProps {
  vaultStatus: VaultStatus | null;
  loading?: boolean;
  onVaultChanged: (nextStatus: VaultStatus) => void;
}

export function VaultStatusBar({
  vaultStatus,
  loading = false,
  onVaultChanged,
}: VaultStatusBarProps) {
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importPayload, setImportPayload] = useState('');
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const handleSetupPin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = pin.trim();
    if (!/^\d{6,}$/.test(cleaned)) {
      setError('Master PIN must be at least 6 digits.');

      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const next = await setupVaultPin(cleaned);
      setPin('');
      onVaultChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to configure Master PIN.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlock = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = pin.trim();
    if (!cleaned) {
      setError('Enter your Master PIN to unlock the Local Vault.');

      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const next = await unlockVault(cleaned);
      setPin('');
      onVaultChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlock Local Vault.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLock = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const next = await lockVault();
      setPin('');
      onVaultChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to lock Local Vault.');
    } finally {
      setSubmitting(false);
    }
  };

  const resetExportModal = () => {
    setExportOpen(false);
    setExportPassphrase('');
    setExportError(null);
  };

  const resetImportModal = () => {
    setImportOpen(false);
    setImportPassphrase('');
    setImportPayload('');
    setImportFileName(null);
    setImportError(null);
  };

  const handleExportSubmit = async () => {
    const trimmed = exportPassphrase.trim();
    if (trimmed.length < 8) {
      setExportError('Backup passphrase must be at least 8 characters.');

      return;
    }

    setExportBusy(true);
    setExportError(null);
    try {
      const res = await exportVaultBackup(trimmed);
      triggerZtvaultDownload(res.backupBase64);
      setNotice(
        `Exported encrypted .ztvault backup (${res.bytes} bytes, ${res.format}).`,
      );
      resetExportModal();
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Failed to export .ztvault backup.',
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleImportFile = async (file: File) => {
    setImportError(null);
    try {
      const buffer = await file.arrayBuffer();
      setImportPayload(arrayBufferToBase64(buffer));
      setImportFileName(file.name);
    } catch {
      setImportError('Unable to read the selected .ztvault file.');
    }
  };

  const handleImportSubmit = async () => {
    const trimmedPass = importPassphrase.trim();
    const cleanedPayload = importPayload.trim();
    if (!trimmedPass) {
      setImportError('Enter the passphrase used to encrypt this .ztvault backup.');

      return;
    }
    if (cleanedPayload.length < 16) {
      setImportError('Select a .ztvault file or paste a valid base64 backup payload.');

      return;
    }

    setImportBusy(true);
    setImportError(null);
    try {
      const res = await importVaultBackup({
        passphrase: trimmedPass,
        backupBase64: cleanedPayload,
      });
      setNotice(
        `Imported ${res.imported} encrypted broker credential(s) from .ztvault backup.`,
      );
      resetImportModal();
      onVaultChanged(res);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Failed to import .ztvault backup.',
      );
    } finally {
      setImportBusy(false);
    }
  };

  if (loading && !vaultStatus) {
    return (
      <section
        aria-label="Local Vault status"
        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--muted)]"
      >
        Checking Local Vault status...
      </section>
    );
  }

  const configured = vaultStatus?.configured ?? false;
  const locked = vaultStatus?.locked ?? true;
  const dpapiEnabled = vaultStatus?.dpapiEnabled ?? false;
  const autoLockMinutes = vaultStatus
    ? Math.max(1, Math.round(vaultStatus.autoLockSeconds / 60))
    : 15;

  const statusBadge = !configured
    ? { label: 'Not Configured', color: 'warning' as const }
    : locked
      ? { label: 'Locked', color: 'danger' as const }
      : { label: 'Unlocked', color: 'success' as const };

  return (
    <section
      aria-label="Local Vault status"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            {!configured ? (
              <ShieldOff
                size={18}
                className="text-amber-500"
                aria-hidden="true"
              />
            ) : locked ? (
              <Lock
                size={18}
                className="text-rose-500"
                aria-hidden="true"
              />
            ) : (
              <ShieldCheck
                size={18}
                className="text-emerald-500"
                aria-hidden="true"
              />
            )}
            <span className="text-sm font-semibold">Local Vault</span>
          </div>

          <Chip color={statusBadge.color}>{statusBadge.label}</Chip>

          <Chip color={dpapiEnabled ? 'accent' : 'default'}>
            {dpapiEnabled ? 'Windows DPAPI Active' : 'Local Keystore'}
          </Chip>

          {configured && !locked && (
            <span className="text-xs text-[var(--muted)]">
              Auto-locks after {autoLockMinutes}m idle
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!configured && (
            <form
              onSubmit={(event) => void handleSetupPin(event)}
              className="flex flex-wrap items-end gap-2"
            >
              <Input
                label="Setup 6-digit Master PIN"
                labelHidden
                type="password"
                autoComplete="new-password"
                placeholder="Enter 6-digit Master PIN"
                value={pin}
                onChange={setPin}
                className="w-52"
                inputProps={{ inputMode: 'numeric', 'aria-label': 'Setup 6-digit Master PIN' }}
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                isDisabled={submitting}
              >
                <KeyRound size={14} />
                <span>{submitting ? 'Saving...' : 'Setup Master PIN'}</span>
              </Button>
            </form>
          )}

          {configured && locked && (
            <form
              onSubmit={(event) => void handleUnlock(event)}
              className="flex flex-wrap items-end gap-2"
            >
              <Input
                label="Master PIN"
                labelHidden
                type="password"
                autoComplete="current-password"
                placeholder="Enter Master PIN"
                value={pin}
                onChange={setPin}
                className="w-48"
                inputProps={{ inputMode: 'numeric', 'aria-label': 'Master PIN' }}
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                isDisabled={submitting}
              >
                <Unlock size={14} />
                <span>{submitting ? 'Unlocking...' : 'Unlock Vault'}</span>
              </Button>
            </form>
          )}

          {configured && !locked && (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="vault-export-open-btn"
                isDisabled={submitting}
                onPress={() => {
                  setExportError(null);
                  setExportOpen(true);
                }}
              >
                <Download size={14} />
                <span>Export .ztvault</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="vault-import-open-btn"
                isDisabled={submitting}
                onPress={() => {
                  setImportError(null);
                  setImportOpen(true);
                }}
              >
                <Upload size={14} />
                <span>Import .ztvault</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                isDisabled={submitting}
                onPress={() => void handleLock()}
              >
                <Lock size={14} />
                <span>{submitting ? 'Locking...' : 'Lock Vault'}</span>
              </Button>
            </>
          )}
        </div>
      </div>

      {notice && (
        <div
          className="mt-3"
          data-testid="vault-backup-notice"
        >
          <Alert
            status="success"
            title="Vault Backup"
            onDismiss={() => setNotice(null)}
          >
            {notice}
          </Alert>
        </div>
      )}

      {error && (
        <div className="mt-3">
          <Alert
            status="danger"
            title="Vault action failed"
            onDismiss={() => setError(null)}
          >
            {error}
          </Alert>
        </div>
      )}

      {/* Export .ztvault Modal */}
      <Modal
        hideTrigger
        isOpen={exportOpen}
        isDismissable={!exportBusy}
        onOpenChange={(open) => {
          if (!open && !exportBusy) {
            resetExportModal();
          }
        }}
        label="Export .ztvault Backup"
        title="Export Encrypted .ztvault Backup"
        closeLabel="Cancel"
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              isDisabled={exportBusy}
              onPress={resetExportModal}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              data-testid="vault-export-confirm-btn"
              isDisabled={exportBusy}
              onPress={() => void handleExportSubmit()}
            >
              <Download size={14} />
              <span>{exportBusy ? 'Exporting...' : 'Download .ztvault'}</span>
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-[var(--muted)]">
            Encrypts your Local Vault credentials with a backup passphrase (min 8
            characters). Nothing is written to browser storage.
          </p>
          <Input
            label="Backup Passphrase"
            type="password"
            autoComplete="new-password"
            placeholder="Enter at least 8 characters"
            value={exportPassphrase}
            onChange={setExportPassphrase}
            error={exportError ?? undefined}
            inputProps={{
              'aria-label': 'Export backup passphrase',
            }}
          />
        </div>
      </Modal>

      {/* Import .ztvault Modal */}
      <Modal
        hideTrigger
        isOpen={importOpen}
        isDismissable={!importBusy}
        onOpenChange={(open) => {
          if (!open && !importBusy) {
            resetImportModal();
          }
        }}
        label="Import .ztvault Backup"
        title="Import Encrypted .ztvault Backup"
        closeLabel="Cancel"
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              isDisabled={importBusy}
              onPress={resetImportModal}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              data-testid="vault-import-confirm-btn"
              isDisabled={importBusy}
              onPress={() => void handleImportSubmit()}
            >
              <Upload size={14} />
              <span>{importBusy ? 'Importing...' : 'Restore .ztvault'}</span>
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-[var(--muted)]">
            Choose a <code>.ztvault</code> file or paste its base64 payload, then enter
            the passphrase to decrypt directly inside the backend Local Vault.
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <FileButton
              label={importFileName ? `Selected: ${importFileName}` : 'Choose .ztvault File'}
              icon={<Upload size={13} aria-hidden="true" />}
              acceptedFileTypes={['.ztvault', 'application/octet-stream', 'text/plain']}
              isDisabled={importBusy}
              onSelect={(file) => void handleImportFile(file)}
            />
          </div>

          <TextArea
            label="Encrypted .ztvault Base64 Payload"
            placeholder="Paste base64 .ztvault payload or select a file above"
            value={importPayload}
            onChange={setImportPayload}
            inputProps={{
              rows: 3,
            }}
          />

          <Input
            label="Backup Passphrase"
            type="password"
            autoComplete="current-password"
            placeholder="Enter backup passphrase"
            value={importPassphrase}
            onChange={setImportPassphrase}
            error={importError ?? undefined}
            inputProps={{
              'aria-label': 'Import backup passphrase',
            }}
          />
        </div>
      </Modal>
    </section>
  );
}
