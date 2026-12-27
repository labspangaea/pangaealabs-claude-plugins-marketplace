import { doSuite } from './actions.suite';

doSuite({
  short: 'PR',
  web: 'https://github.com/acme/demo',
  tool: 'gh',
  issue: '/issues/7',
  note: '#issuecomment-0',
  request: '/pull/',
  commit: '/commit/',
});
