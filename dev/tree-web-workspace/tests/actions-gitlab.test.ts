import { doSuite } from './actions.suite';

doSuite({
  short: 'MR',
  web: 'https://gitlab.com/acme/tools/demo',
  tool: 'glab',
  issue: '/-/issues/7',
  note: '#note_1',
  request: '/-/merge_requests/',
  commit: '/-/commit/',
});
