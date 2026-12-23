import { fireEvent as nativeEvents } from '@testing-library/react';
import originalUserEvent from '@testing-library/user-event';

/** Exercise migrated controls through their actual HeroUI popup inputs. */
export const fireEvent = Object.assign(
  (...args: Parameters<typeof nativeEvents>) => nativeEvents(...args),
  {
    ...nativeEvents,
    change(
      element: Element,
      options: { target?: { value?: string; checked?: boolean } },
    ) {
      if (element instanceof HTMLButtonElement && element.closest('.zt-color-picker')) {
        nativeEvents.click(element);
        const field = document.querySelector<HTMLInputElement>(
          '[data-slot="color-field-input"], .color-field input',
        );
        if (!field) {
          throw new Error('Open the color editor before editing its hex value.');
        }
        nativeEvents.change(field, options);
        nativeEvents.blur(field);
        nativeEvents.keyDown(field, { key: 'Enter' });
        nativeEvents.keyDown(field, { key: 'Escape' });

        return true;
      }
      if (
        element.getAttribute('aria-haspopup') === 'listbox' &&
        element instanceof HTMLButtonElement
      ) {
        nativeEvents.click(element);
        const option = [
          ...document.querySelectorAll<HTMLElement>('[role="option"]'),
        ].find((option) => option.dataset.value === String(options.target?.value));
        if (!option) {
          throw new Error(`Select option is unavailable: ${options.target?.value}`);
        }
        nativeEvents.click(option);

        return true;
      }

      return nativeEvents.change(element, options);
    },
  },
);

export const userEvent = {
  ...originalUserEvent,
  setup: (...args: Parameters<typeof originalUserEvent.setup>) => {
    const user = originalUserEvent.setup(...args);

    return {
      ...user,
      async selectOptions(
        element: Element,
        values: string | string[] | HTMLElement | HTMLElement[],
      ) {
        if (element instanceof HTMLSelectElement) {
          return user.selectOptions(element, values);
        }
        await user.click(element);
        const value = Array.isArray(values) ? values[0] : values;
        const option =
          typeof value === 'string'
            ? [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
                (option) =>
                  option.dataset.value === value || option.textContent?.trim() === value,
              )
            : value;
        if (!option) {
          throw new Error(`Select option is unavailable: ${String(value)}`);
        }
        await user.click(option);
      },
    };
  },
};
