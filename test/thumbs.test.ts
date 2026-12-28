import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMissingThumb, loadThumb, thumbSources } from '../src/thumbs.ts';

const PLAIN = 'https://i.ytimg.com/vi/abc/mqdefault.jpg';
const CUSTOM = 'https://i.ytimg.com/vi/abc/hqdefault_custom_3.jpg?sqp=x&rs=y';

/** Just enough of an <img> to replay what the browser reports for each address. */
class FakeImg extends EventTarget {
  src = '';
  naturalWidth = 0;
  naturalHeight = 0;
  removeAttribute(): void {
    this.src = '';
  }
  loads(w: number, h: number): void {
    this.naturalWidth = w;
    this.naturalHeight = h;
    this.dispatchEvent(new Event('load'));
  }
  fails(): void {
    this.dispatchEvent(new Event('error'));
  }
}
const start = (sources: string[]) => {
  const img = new FakeImg();
  loadThumb(img as unknown as HTMLImageElement, sources);
  return img;
};

test('tries the stored image first, then the plain one, without blanks or repeats', () => {
  assert.deepEqual(thumbSources(CUSTOM, 'abc'), [CUSTOM, PLAIN]);
  assert.deepEqual(thumbSources(undefined, 'abc'), [PLAIN]);
  assert.deepEqual(thumbSources('', 'abc'), [PLAIN]);
  assert.deepEqual(thumbSources(PLAIN, 'abc'), [PLAIN]);
  assert.deepEqual(thumbSources(undefined, undefined), []);
});

test('only a 120×90 image from YouTube counts as missing', () => {
  assert.equal(isMissingThumb(CUSTOM, 120, 90), true);
  assert.equal(isMissingThumb(CUSTOM, 336, 188), false);
  assert.equal(isMissingThumb('https://images.nebula.tv/x', 120, 90), false);
});

test('a working image is kept', () => {
  const img = start([CUSTOM, PLAIN]);
  img.loads(336, 188);
  assert.equal(img.src, CUSTOM);
});

test('a grey stand-in or an error moves on to the plain image', () => {
  const grey = start([CUSTOM, PLAIN]);
  grey.loads(120, 90);
  assert.equal(grey.src, PLAIN);
  const error = start([CUSTOM, PLAIN]);
  error.fails();
  assert.equal(error.src, PLAIN);
});

test('stops when nothing works', () => {
  const img = start([CUSTOM, PLAIN]);
  img.fails();
  img.loads(120, 90);
  assert.equal(img.src, '');
  img.fails();
  assert.equal(img.src, '');
});
