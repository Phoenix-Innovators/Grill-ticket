import { registerSessionResolvers } from './session.js';
import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { checkSources, createJiraIssueReader } from './source-access.mjs';

const resolver = new Resolver();

export const readJiraIssueSource = createJiraIssueReader(api, route);

resolver.define('sources.check', (request) => checkSources(request, readJiraIssueSource));

registerSessionResolvers(resolver, { readJiraIssueSource });

export const handler = resolver.getDefinitions();
