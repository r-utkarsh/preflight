/**
 * Single place where Preflight obtains user-scoped API access.
 * The development diagnostic can scope an impersonated user to one async call chain via AsyncLocalStorage;
 * nothing is stored in module-level state, so warm invocations cannot leak a user between requests.
 */
import api from '@forge/api';
import { AsyncLocalStorage } from 'node:async_hooks';

const impersonation = new AsyncLocalStorage<string>();

export const asUser = () => {
  const accountId = impersonation.getStore();
  return accountId ? api.asUser(accountId) : api.asUser();
};

export function runAs<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  return impersonation.run(accountId, fn);
}
