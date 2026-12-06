/**
 * Single place where Preflight obtains user-scoped API access.
 * Every Jira and Teamwork Graph call goes through here, so all requests carry the viewer's permissions.
 */
import api from '@forge/api';

export const asUser = () => api.asUser();
