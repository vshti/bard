import { expect, test } from 'vitest';
import { joinKey, splitKey } from '../../src/platform/keyText';

const ID = '123-ab_c.apps.googleusercontent.com';
const SECRET = 'GOCSPX-a_made-up-secret1234';
const BOTH = { clientId: ID, clientSecret: SECRET };

test('a key goes to another device as one line and comes out of it whole', () => {
  expect(splitKey(joinKey({ id: ID, secret: SECRET })!)).toEqual(BOTH);
  for (const none of [null, {}, { id: ID }, { id: ID, secret: null }]) expect(joinKey(none)).toBeNull();
});

test.each([
  ['two lines', `${ID}\n${SECRET}\n`],
  ['two lines in a field for one', `${ID}${SECRET}`],
  ["Google's page", `Client ID\n${ID}\nClient secret\n${SECRET}`],
  ["Google's file", JSON.stringify({ installed: { client_id: ID, project_id: 'bard', client_secret: SECRET, redirect_uris: ['http://localhost'] } })],
])('takes %s', (_, text) => expect(splitKey(text)).toEqual(BOTH));

test.each(['', ID, SECRET, `${ID} GOC`, `${ID} and something else that is long`])('leaves "%s" as it is', (text) => expect(splitKey(text)).toBeNull());
