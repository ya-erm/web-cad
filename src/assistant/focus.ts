import { create } from 'zustand';

export const useFocus = create<{
  features: string[];
  drawing: { kind: string; id: string } | null;
}>(() => ({ features: [], drawing: null }));
