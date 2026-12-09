import { describe, expect, it } from 'vitest';
import { looksLikeEcho } from './speechTranscript';

describe('looksLikeEcho', () => {
  const tutor = 'Hello, friend! I am happy to see you. What is your name?';
  it('detects the tutor voice picked up by the mic', () => {
    expect(looksLikeEcho('I am happy to see you what is your name', tutor)).toBe(true);
  });
  it('lets a real answer through', () => {
    expect(looksLikeEcho('My name is Tom', tutor)).toBe(false);
    expect(looksLikeEcho('Hi', tutor)).toBe(false);
  });
});
