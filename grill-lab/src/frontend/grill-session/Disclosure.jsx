import React, { useState } from 'react';
import { Box, Button, Inline, Stack } from '@forge/react';

/** A heading that opens and closes the content under it. UI Kit has no such component. */
export const Disclosure = ({ label, startsOpen = false, children }) => {
  const [isOpen, setIsOpen] = useState(startsOpen);
  return (
    <Stack space="space.050">
      <Inline>
        <Button
          appearance="subtle"
          spacing="compact"
          iconBefore={isOpen ? 'chevron-down' : 'chevron-right'}
          onClick={() => setIsOpen(!isOpen)}
        >
          {label}
        </Button>
      </Inline>
      {isOpen && <Box paddingInlineStart="space.300">{children}</Box>}
    </Stack>
  );
};
