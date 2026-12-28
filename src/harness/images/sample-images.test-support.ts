// Pictures of 37x21 px made by Pillow. The PNG is whole; of the others only the header is kept, which is all that is read.

const bytes = (base64: string): Uint8Array => new Uint8Array(Buffer.from(base64, "base64"));

export const PNG = bytes("iVBORw0KGgoAAAANSUhEUgAAACUAAAAVCAIAAABOhrD5AAAAJklEQVR4nGM8ISfHQEfARE/LRu0btW/UvlH7Ru0btW/UvlH7qAAAHhgBLsVnFNAAAAAASUVORK5CYII=");
export const GIF_HEADER = bytes("R0lGODdhJQAVAIEAAMgeHg==");
export const PROGRESSIVE_JPEG_HEADER = bytes("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6/+b9//j/2wBDASstLTw1PHZBQXb4pYyl+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj/wgARCAAVACUDASI=");
export const WEBP_LOSSY_HEADER = bytes("UklGRkYAAABXRUJQVlA4IDoAAAAwAwCdASolABUAPzk=");
export const WEBP_LOSSLESS_HEADER = bytes("UklGRh4AAABXRUJQVlA4TBEAAAAvJAAFAAdQjyLXo/8=");
export const WEBP_ALPHA_HEADER = bytes("UklGRmoAAABXRUJQVlA4WAoAAAAQAAAAJAAAFAAAQUw=");
