import React from 'react';
import { Stack } from 'expo-router';
import { useTheme } from '../../src/theme';

export default function PipelineLayout() {
  const theme = useTheme();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: theme.bg },
      }}
    >
      <Stack.Screen name="lead/[id]" options={{ presentation: 'card' }} />
    </Stack>
  );
}
