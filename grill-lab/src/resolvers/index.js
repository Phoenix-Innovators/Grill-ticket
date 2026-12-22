import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { registerSessionResolvers } from './session.js';
import { checkSources, createJiraIssueReader } from './source-access.mjs';
import { createTicketAccessChecker } from './ticketAccess.js';
import { createIssuePermissionChecker } from '../permissions/issuePermissions.mjs';
import { createSourceRevalidator } from './sourceRevalidation.js';
import { listAssociatedSourceIds } from '../db/sourceStore.js';

const resolver = new Resolver();

export const readJiraIssueSource = createJiraIssueReader(api, route);

resolver.define('sources.check', (request) => checkSources(request, readJiraIssueSource));

registerSessionResolvers(resolver, {
  readTicket: readJiraIssueSource,
  checkTicketAccess: createTicketAccessChecker(api, route),
  canEditIssue: createIssuePermissionChecker(api, route),
  revalidateSources: createSourceRevalidator({ listSources: listAssociatedSourceIds }),
});

export const handler = resolver.getDefinitions();
