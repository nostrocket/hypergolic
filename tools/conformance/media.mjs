export const mediaFixture = 'finite-media.spec.ts';
export const mediaBrowserCases = [
  ['media-retirement', 'session-retirement-and-preemption', 'retains canonical IDs and delivers one terminal notification to late listeners',
    ['Media keeps terminal delivery and uses canonical IDs with late controls and unknown causes']],
  ['media-output', 'ownership-model', 'scopes player commands and output to the owning guest across focus changes',
    ['a verified napplet reports its own playback, accepts shell pause and loses output on retirement',
     'independent shell and napplet publishers retain scoped lifecycle when output focus moves']],
  ['media-finite-seek', 'shell-behavior', 'forwards finite audio format and long-form seek through the verified guest binding',
    ['finite audio format and long-form seek cross the authenticated Media bridge']],
];
