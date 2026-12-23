import { apiErrorMessage } from '../../../../shared/api/errorMessage.ts';

export function getErrorMessage(err: unknown): string {
  return apiErrorMessage(err);
}
