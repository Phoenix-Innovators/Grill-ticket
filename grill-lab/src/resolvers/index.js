import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { registerSessionResolvers } from './session.js';
import { checkSources, createJiraIssueReader } from './source-access.mjs';
import { createTicketAccessChecker } from './ticketAccess.js';

const resolver = new Resolver();

export const readJiraIssueSource = createJiraIssueReader(api, route);

resolver.define('sources.check', (request) => checkSources(request, readJiraIssueSource));

registerSessionResolvers(resolver, { checkTicketAccess: createTicketAccessChecker(api, route) });

export const handler = resolver.getDefinitions();
