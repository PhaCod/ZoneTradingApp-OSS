import { useEffect, useState } from 'react';

import { ArrowRight, Eye, EyeOff, Mail, LockKeyhole } from 'lucide-react';

import { Button, Input, Modal } from '../../../../shared/ui/index.ts';

import { Brand } from '../../../../shared/ui/brand/Brand.tsx';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';

import { authenticate, loadAuthConfig } from '../../api.ts';

import './login-dialog.css';

export function LoginDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [registerChoice, setRegister] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // Core's policy hides sign-up when registration is disabled (packaged desktop).
  const [registrationEnabled, setRegistrationEnabled] = useState(true);
  useEffect(() => {
    let active = true;
    void loadAuthConfig().then((config) => {
      if (active && config?.registrationEnabled === false) {
        setRegistrationEnabled(false);
      }
    });

    return () => {
      active = false;
    };
  }, []);
  const register = registerChoice && registrationEnabled;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const title = t(register ? 'createAccount' : 'signIn');

  const minPasswordLength = register ? 10 : 1;

  const canSubmit =
    !busy && Boolean(email.trim()) && password.length >= minPasswordLength;

  /* ========================================
     Authentication
     ======================================== */

  const handleSubmit = async () => {
    if (!canSubmit) {
      return;
    }

    setBusy(true);
    setError('');

    try {
      await authenticate(email.trim(), password, register);

      setPassword('');
      setShowPassword(false);

      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('loadError'));
    } finally {
      setBusy(false);
    }
  };

  /* ========================================
     Switch login / register
     ======================================== */

  const switchMode = () => {
    if (busy) {
      return;
    }

    setRegister((value) => !value);
    setShowPassword(false);
    setError('');
  };

  return (
    <Modal
      hideTrigger
      hideFooter
      titleHidden
      isOpen
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose();
        }
      }}
      label={title}
      title={title}
      closeLabel={t('close')}
      className="login-dialog"
      bodyClassName="login-dialog-body"
      backdropClassName="backdrop-blur-sm"
    >
      {/* ========================================
          Heading
          ======================================== */}

      <div className="login-heading">
        <div className="login-brand">
          <Brand showName={false} />
        </div>

        <h2>{title}</h2>
      </div>

      {/* ========================================
          Login form
          ======================================== */}

      <form
        className="login-form"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        {/* Email */}

        <div className="login-field">
          <label
            htmlFor="login-email"
            className="login-field-label"
          >
            {t('email')}
          </label>

          <div className="login-input-wrapper">
            <Mail
              size={14}
              strokeWidth={1.7}
              className="login-input-icon"
              aria-hidden="true"
            />

            <Input
              label={t('email')}
              labelHidden
              className="login-input"
              value={email}
              onChange={(value) => {
                setEmail(value);

                if (error) {
                  setError('');
                }
              }}
              type="email"
              autoComplete="username"
              placeholder="you@example.com"
              inputProps={{
                id: 'login-email',
                autoFocus: true,
                required: true,
                maxLength: 254,
                disabled: busy,
                spellCheck: false,
              }}
            />
          </div>
        </div>

        {/* Password */}

        <div className="login-field">
          <label
            htmlFor="login-password"
            className="login-field-label"
          >
            {t('password')}
          </label>

          <div className="login-input-wrapper login-password-wrapper">
            <LockKeyhole
              size={14}
              strokeWidth={1.7}
              className="login-input-icon"
              aria-hidden="true"
            />

            <Input
              label={t('password')}
              labelHidden
              className="login-input login-password-input"
              value={password}
              onChange={(value) => {
                setPassword(value);

                if (error) {
                  setError('');
                }
              }}
              type={showPassword ? 'text' : 'password'}
              autoComplete={register ? 'new-password' : 'current-password'}
              inputProps={{
                id: 'login-password',
                required: true,
                minLength: minPasswordLength,
                maxLength: 256,
                disabled: busy,
                spellCheck: false,
              }}
            />

            {/* Show / hide password */}

            <Button
              type="button"
              variant="ghost"
              isIconOnly
              className="login-password-toggle"
              isDisabled={busy}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              onPress={() => {
                setShowPassword((value) => !value);
              }}
            >
              {showPassword ? (
                <EyeOff
                  size={14}
                  strokeWidth={1.7}
                />
              ) : (
                <Eye
                  size={14}
                  strokeWidth={1.7}
                />
              )}
            </Button>
          </div>

          {register && <p className="login-field-hint">{t('passwordMinimumLength')}</p>}
        </div>

        {/* Error */}

        {error && (
          <p
            role="alert"
            className="login-error"
          >
            {error}
          </p>
        )}

        {/* Submit */}

        <Button
          type="submit"
          className="login-submit"
          isPending={busy}
          isDisabled={!canSubmit}
        >
          <span>{busy ? t('signingIn') : title}</span>

          {!busy && (
            <ArrowRight
              size={14}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          )}
        </Button>
      </form>

      {/* ========================================
          Footer
          ======================================== */}

      {registrationEnabled && (
        <>
          <div
            className="login-separator"
            aria-hidden="true"
          />

          <div className="login-footer">
            <span className="login-footer-description">
              {t(register ? 'haveAccount' : 'needAccount')}
            </span>

            <Button
              type="button"
              variant="ghost"
              className="login-mode-button"
              isDisabled={busy}
              onPress={switchMode}
            >
              {t(register ? 'signIn' : 'createAccount')}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
