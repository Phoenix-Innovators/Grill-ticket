import Ajv2020 from 'ajv/dist/2020.js';
import { createRequire } from 'node:module';
import { MAX_TEXT_CHARS } from './settings.mjs';

const require = createRequire(import.meta.url);
const schema = require('./ai-response.schema.json');
const ajv = new Ajv2020({ strictTypes: false});
const validateShape = ajv.compile(schema);
