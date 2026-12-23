import type { Dispatch, SetStateAction } from 'react';

export interface Props {
  error: string;
  setError: Dispatch<SetStateAction<string | null>>;
}
