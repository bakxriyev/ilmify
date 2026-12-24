import { instagramName, instagramPost } from './instagram';

describe('instagram links', () => {
  it('reads a profile name', () => {
    for (const x of ['ilmify.edu', '@ilmify.edu', ' https://www.instagram.com/ilmify.edu/ ', 'instagram.com/Ilmify.Edu?igsh=abc', 'https://instagram.com/ilmify.edu#x']) expect(instagramName(x)).toBe('ilmify.edu');
    for (const x of ['', null, 'a b', 'https://t.me/ilmify', 'https://www.instagram.com/p/', 'https://www.instagram.com/p/DhTFGBmjRMd/', '<script>', 'a/../b', '.name', 'name.', 'a..b', 'x'.repeat(31), 'https://evil.com/instagram.com/ilmify']) expect(instagramName(x)).toBeNull();
  });
  it('reads a post or a reel', () => {
    expect(instagramPost('https://www.instagram.com/p/DhTFGBmjRMd/?utm_source=ig_embed')).toBe('p/DhTFGBmjRMd');
    expect(instagramPost('https://www.instagram.com/reel/DhTr-_fTMke/?igsh=1')).toBe('reel/DhTr-_fTMke');
    expect(instagramPost('instagram.com/reels/DhTrEHfTMke')).toBe('reel/DhTrEHfTMke');
    expect(instagramPost('https://www.instagram.com/ilmify.edu/p/DhTFGBmjRMd/')).toBe('p/DhTFGBmjRMd');
    for (const x of ['', 'https://www.instagram.com/ilmify.edu/', 'https://evil.com/p/DhTFGBmjRMd', 'https://www.instagram.com/p/"><b/', 'https://www.instagram.com/stories/a/123456/']) expect(instagramPost(x)).toBeNull();
  });
});
