import React from 'react';
import {
  Box, Button, CodeBlock, Heading, Inline, Link, List, ListItem, Lozenge, SectionMessage, Stack, Strong,
  Text,
} from '@forge/react';
import { Disclosure } from '../grill-session/Disclosure';
import {
  SOURCE_STATUS, confidenceNote, labelFor, openQuestions, sourceSummary, sourcesFor,
} from './guidanceView';

/**
 * A label that keeps its full width beside long text. Without this, a narrow panel squeezes
 * the label and cuts it short ("Prop...").
 */
const Label = ({ appearance, children }) => (
  <Box xcss={{ flexShrink: 0 }}>
    <Lozenge appearance={appearance} maxWidth="none">{children}</Lozenge>
  </Box>
);

/** A Fact, Conclusion, Proposal, Assumption or Unknown label. */
const KindLabel = ({ item, sources }) => {
  const label = labelFor(item, sources);
  return <Label appearance={label.appearance}>{label.text}</Label>;
};

/** The sources one statement or step relies on, by name, so evidence sits next to the claim. */
const SourceLine = ({ item, sources }) => {
  if (!item.sourceIds || item.sourceIds.length === 0) {
    return <Text size="small" color="color.text.subtle">No source</Text>;
  }
  const names = sourcesFor(item.sourceIds, sources).map((source) =>
    source.status === 'verified' ? source.title : `${source.title} (${SOURCE_STATUS[source.status].text.toLowerCase()})`
  );
  return <Text size="small" color="color.text.subtle">{`Source: ${names.join(', ')}`}</Text>;
};

const Section = ({ title, children }) => (
  <Stack space="space.100">
    <Heading as="h4" size="xsmall">{title}</Heading>
    {children}
  </Stack>
);

/**
 * One code example.
 *
 * There is no Copy button on purpose. UI Kit code runs in a hidden frame, so the browser blocks
 * the clipboard ("Document is not focused"). Jira draws the code itself, so people can select
 * it and copy it.
 */
const CodeExample = ({ example }) => (
  <Stack space="space.075">
    <Inline>
      <Lozenge appearance="discovery">Proposal</Lozenge>
    </Inline>
    <CodeBlock text={example.code} language={example.language || 'text'} shouldWrapLongLines />
    {example.note && <Text size="small" color="color.text.subtle">{example.note}</Text>}
  </Stack>
);

/** One source: its status, a link when there is one, and the part that was used. */
const SourceItem = ({ source }) => {
  const status = SOURCE_STATUS[source.status] || SOURCE_STATUS.unavailable;
  return (
    <Stack space="space.050">
      <Inline spread="space-between" alignBlock="center" space="space.100">
        {source.link && source.status !== 'unavailable' ? (
          <Link href={source.link} openNewTab>{source.title}</Link>
        ) : (
          <Text>{source.title}</Text>
        )}
        <Label appearance={status.appearance}>{status.text}</Label>
      </Inline>
      {source.status === 'unavailable' && (
        <Text size="small" color="color.text.subtle">This source couldn't be read, so nothing here relies on it being checked.</Text>
      )}
      {source.status === 'incomplete' && (
        <Text size="small" color="color.text.subtle">Only part of this source could be read.</Text>
      )}
      {source.excerpt && source.status !== 'unavailable' && (
        <Disclosure label="Show the part used">
          <Stack space="space.050">
            <Text>{source.excerpt}</Text>
            {source.version && <Text size="small" color="color.text.subtle">{`Version: ${source.version}`}</Text>}
          </Stack>
        </Disclosure>
      )}
    </Stack>
  );
};

/**
 * The guidance itself, in the order from docs/ui-ux-user-flows.md (flow 4): the provisional
 * banner, suggested steps, code example, evidence and sources, then ways to verify.
 * The two "what this is based on" sections are added so assumptions and gaps are never hidden.
 *
 * @param {object} guidance Saved guidance from guidance.get
 * @param {Function} onRequestFresh Asks for new guidance
 * @param {boolean} isBusy True while something is running
 */
export const GuidanceResult = ({ guidance, onRequestFresh, isBusy }) => {
  const { response, sources = [] } = guidance;
  const payload = response.payload || {};
  const steps = payload.steps || [];
  const codeExamples = payload.codeExamples || [];
  const verification = payload.verification || [];
  const statements = response.statements || [];
  const gaps = openQuestions(guidance);
  const gapIds = gaps.map((s) => s.id);
  const knownStatements = statements.filter((s) => !gapIds.includes(s.id));
  const unreadSources = sources.filter((s) => s.status !== 'verified');
  const note = confidenceNote(guidance);
  const summary = sourceSummary(sources);

  return (
    <Stack space="space.250">
      {note ? (
        <SectionMessage appearance="warning" title="Provisional guidance">
          <Stack space="space.100">
            <Text>{note}</Text>
            <Inline>
              <Button isDisabled={isBusy} onClick={onRequestFresh}>Request fresh review</Button>
            </Inline>
          </Stack>
        </SectionMessage>
      ) : (
        <Text color="color.text.subtle">
          {`Based on approved criteria${guidance.criteriaVersion ? ` v${guidance.criteriaVersion}` : ''}.`}
        </Text>
      )}

      {guidance.question && (
        <Text>
          <Strong>You asked: </Strong>
          {guidance.question}
        </Text>
      )}

      <Section title="Suggested steps">
        {steps.length === 0 ? (
          <Text>No steps came back. Try asking for more detail.</Text>
        ) : (
          <Stack space="space.150">
            {steps.map((step, index) => (
              <Stack key={index} space="space.050">
                <Inline spread="space-between" alignBlock="start" space="space.100">
                  <Box xcss={{ flexShrink: 1 }}>
                    <Text>{`${index + 1}. ${step.text}`}</Text>
                  </Box>
                  <KindLabel item={step} sources={sources} />
                </Inline>
                <SourceLine item={step} sources={sources} />
              </Stack>
            ))}
          </Stack>
        )}
      </Section>

      {codeExamples.length > 0 && (
        <Section title={codeExamples.length === 1 ? 'Example' : 'Examples'}>
          <Text size="small" color="color.text.subtle">Proposed code. Grill Lab never runs it. Select the code to copy it, and check it before you use it.</Text>
          {codeExamples.map((example, index) => <CodeExample key={index} example={example} />)}
        </Section>
      )}

      {knownStatements.length > 0 && (
        <Section title="What this is based on">
          <Stack space="space.100">
            {knownStatements.map((statement) => (
              <Stack key={statement.id} space="space.050">
                <Inline spread="space-between" alignBlock="start" space="space.100">
                  <Box xcss={{ flexShrink: 1 }}><Text>{statement.text}</Text></Box>
                  <KindLabel item={statement} sources={sources} />
                </Inline>
                <SourceLine item={statement} sources={sources} />
              </Stack>
            ))}
          </Stack>
        </Section>
      )}

      {(gaps.length > 0 || unreadSources.length > 0) && (
        <Section title="Gaps and open questions">
          <Stack space="space.100">
            {gaps.map((statement) => (
              <Stack key={statement.id} space="space.050">
                <Inline spread="space-between" alignBlock="start" space="space.100">
                  <Box xcss={{ flexShrink: 1 }}><Text>{statement.text}</Text></Box>
                  <KindLabel item={statement} sources={sources} />
                </Inline>
                <SourceLine item={statement} sources={sources} />
              </Stack>
            ))}
            {unreadSources.map((source) => (
              <Inline key={source.id} spread="space-between" alignBlock="start" space="space.100">
                <Box xcss={{ flexShrink: 1 }}>
                  <Text>
                    {source.status === 'unavailable'
                      ? `${source.title} couldn't be read.`
                      : `${source.title} was only partly read.`}
                  </Text>
                </Box>
                <Label appearance="removed">Missing evidence</Label>
              </Inline>
            ))}
          </Stack>
        </Section>
      )}

      <Section title="Sources">
        {sources.length === 0 ? (
          <Text>No sources were used. Nothing here is backed by evidence yet.</Text>
        ) : (
          <Stack space="space.150">
            <Text size="small" color="color.text.subtle">{`${summary.verified} of ${summary.total} verified`}</Text>
            {sources.map((source) => <SourceItem key={source.id} source={source} />)}
          </Stack>
        )}
      </Section>

      <Section title="Ways to verify">
        {verification.length === 0 ? (
          <Text>No checks came back. Decide how you'll test this before you start.</Text>
        ) : (
          <List type="unordered">
            {verification.map((check, index) => <ListItem key={index}>{check}</ListItem>)}
          </List>
        )}
      </Section>
    </Stack>
  );
};
