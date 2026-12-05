import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { checkSources } from './source-access.mjs';

const resolver = new Resolver();

resolver.define('sources.check', (request) => checkSources(request, {
  pageId: process.env.BE08_CONFLUENCE_PAGE_ID,
  readIssue: (issueKey) => api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=summary,description,status,updated`,
  ),
  readLinks: (issueKey) => api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`),
  readPage: (pageId) => api.asUser().requestConfluence(
    route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format&status=current`,
  ),
}));

export const handler = resolver.getDefinitions();
