import { estoqueModule } from './estoque.js';
import type { SyncModule } from './types.js';

/** Módulos disponíveis. Novos módulos (produtos, preços, clientes, pedidos, contas a receber) entram aqui. */
export const modules: SyncModule[] = [estoqueModule];

export function modulesForBlingEvent(event: string): SyncModule[] {
  return modules.filter((m) => m.blingEvents.includes(event));
}

export function getModule(name: string): SyncModule | undefined {
  return modules.find((m) => m.name === name);
}
