import React from 'react';
import { Box, Button, Heading, Inline, Lozenge, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { useCriteriaResults } from './useCriteriaResults';

// What to tell the person for errors where the backend's own message isn't enough.
const ERROR_HELP = {
    AI_FAILED: 'Your Grill session is safe. You can try again.',
    AI_UNCONFIRMED: "We won't try again on our own. Your Grill session is safe.",
};

/**
 * v1 results of a Grill session: the AI's suggested acceptance criteria and the open questions,
 * read-only. Editing and approving come in v2.
 *
 * @param {Function} call Sends one backend operation (mock or real)
 * @param {Function} onBack Hides the results
 */
export const CriteriaResults = ({ call, onBack }) => {
    const { phase, canEdit, sessionId, results, busy, error, open, retry } = useCriteriaResults(call);
    const isBusy = Boolean(busy);

    const backButton = <Button appearance="subtle" isDisabled={isBusy} onClick={onBack}>Hide results</Button>;

    const errorPanel = error && (
        <Box role="alert">
            <Stack space="space.100">
                <SectionMessage appearance="error" title={error.message}>
                    {ERROR_HELP[error.code] && <Text>{ERROR_HELP[error.code]}</Text>}
                </SectionMessage>
                {error.retryable && error.action === 'write' && (
                    <Inline><Button isDisabled={isBusy} onClick={retry}>Try again</Button></Inline>
                )}
                {phase === 'blocked' && <Inline><Button isDisabled={isBusy} onClick={open}>Try again</Button></Inline>}
            </Stack>
        </Box>
    );

    const renderResults = () => (
        <Stack space="space.200">
            <Text color="color.text.subtle">
                Suggested by AI from your answers. Check them before you use them.
            </Text>

            <Stack space="space.100">
                <Heading as="h3" size="xsmall">{`Acceptance criteria (${results.criteria.length})`}</Heading>
                {results.criteria.map((criterion, index) => (
                    <Text key={criterion.id}>{`${index + 1}. ${criterion.text}`}</Text>
                ))}
            </Stack>

            {results.openDecisions.length > 0 && (
                <Stack space="space.100">
                    <Heading as="h3" size="xsmall">{`Open questions (${results.openDecisions.length})`}</Heading>
                    <Text size="small" color="color.text.subtle">Not settled yet. These stay out of the criteria.</Text>
                    {results.openDecisions.map((item) => (
                        <Inline key={item.id} space="space.100" alignBlock="start">
                            {/* A text label, not color alone. */}
                            <Lozenge appearance="moved">{item.skipped ? 'Skipped' : 'Unresolved'}</Lozenge>
                            <Text>{item.text}</Text>
                        </Inline>
                    ))}
                </Stack>
            )}
        </Stack>
    );

    const renderEmpty = () => {
        if (!canEdit) return <Text>Grill session results are private. Only the person who ran the Grill session can see them.</Text>;
        if (!sessionId) return <Text>Start a Grill session first. Results are written from your answers.</Text>;
        return busy ? null : <Text>No results yet.</Text>;
    };

    if (phase === 'loading' && !error) {
        return (
            <Inline space="space.100" alignBlock="center">
                <Spinner size="small" label="Loading" />
                <Text>Loading results</Text>
            </Inline>
        );
    }

    return (
        <Stack space="space.200">
            <Inline spread="space-between" alignBlock="center" space="space.100">
                <Heading as="h2" size="medium">Results</Heading>
                {results && <Lozenge appearance="new">AI suggestion</Lozenge>}
            </Inline>

            {/* Always on the page, so screen readers announce progress without moving focus. */}
            <Box role="status">
                {busy && (
                    <Inline space="space.100" alignBlock="center">
                        <Spinner size="small" />
                        <Text>{busy.message}</Text>
                    </Inline>
                )}
            </Box>

            {errorPanel}

            {phase === 'ready' && (results ? renderResults() : renderEmpty())}

            <Inline>{backButton}</Inline>
        </Stack>
    );
};