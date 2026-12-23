import { create } from 'zustand';

interface ObjectTreeState {
  /** One tree for the workspace; it is rendered by the active chart pane. */
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const useObjectTreeStore = create<ObjectTreeState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((state) => ({ open: !state.open })),
}));
