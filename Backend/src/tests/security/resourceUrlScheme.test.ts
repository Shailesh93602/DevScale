// A resource's url is stored and served back to every reader. Only web links
// are accepted: a javascript: or data: URL is script the moment any client
// renders it as a link.
import { describe, it, expect } from '@jest/globals';
import { createResourceValidation } from '../../validations/resourceValidations';

const base = { title: 'Two pointers', content: 'x', type: 'article' };
const check = (url: string) =>
  createResourceValidation.validate({ ...base, url }).error;

describe('createResourceValidation url', () => {
  it.each([
    'javascript:alert(document.cookie)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
  ])('refuses %s', (url) => {
    expect(check(url)).toBeDefined();
  });

  it.each(['https://example.com/a', 'http://example.com', ''])(
    'accepts %p',
    (url) => {
      expect(check(url)).toBeUndefined();
    }
  );
});
