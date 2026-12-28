//! A small MP4 writer: one video track of already encoded pictures, each shown for as long as it
//! needs to be, so a page that stands still costs one picture.

/// One encoded picture.
pub struct Sample {
    pub key: bool,
    /// When it is first shown, in milliseconds.
    pub at: u64,
    pub data: Vec<u8>,
}

pub struct Video<'a> {
    /// The sample entry's type and its configuration box's (`avc1` with `avcC`, `vp09` with `vpcC`).
    pub entry: [u8; 4],
    pub config: ([u8; 4], &'a [u8]),
    pub width: u16,
    pub height: u16,
    pub samples: &'a [Sample],
    /// When the last picture ends.
    pub end: u64,
}

const TIMESCALE: u32 = 1000;
/// No rotation or scaling.
const MATRIX: [u32; 9] = [0x1_0000, 0, 0, 0, 0x1_0000, 0, 0, 0, 0x4000_0000];

fn boxed(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
    let size = 8 + parts.iter().map(|p| p.len()).sum::<usize>();
    let mut b = Vec::with_capacity(size);
    b.extend((size as u32).to_be_bytes());
    b.extend(kind);
    parts.iter().for_each(|p| b.extend(*p));
    b
}

fn words(list: impl IntoIterator<Item = u32>) -> Vec<u8> {
    list.into_iter().flat_map(u32::to_be_bytes).collect()
}

/// The whole file. The index comes first, so that a player can start before it has read it all.
pub fn file(v: &Video) -> Vec<u8> {
    let head = boxed(b"ftyp", &[b"isom", &words([0x200]), b"isomiso2mp41"]);
    let size: usize = v.samples.iter().map(|s| s.data.len()).sum();
    // The index names where the pictures start, which is after the index: its length does not depend on it.
    let first = head.len() + index(v, 0).len() + 8;
    let mut out = head;
    out.extend(index(v, first as u32));
    out.extend(((size + 8) as u32).to_be_bytes());
    out.extend(b"mdat");
    v.samples.iter().for_each(|s| out.extend(&s.data));
    out
}

fn index(v: &Video, first: u32) -> Vec<u8> {
    let starts = v.samples.iter().map(|s| s.at).skip(1).chain([v.end]);
    let lengths: Vec<u32> = v.samples.iter().zip(starts).map(|(s, next)| next.saturating_sub(s.at) as u32).collect();
    let total: u32 = lengths.iter().sum();
    let count = v.samples.len() as u32;
    let (w, h) = (u32::from(v.width), u32::from(v.height));

    let mut mvhd = words([0, 0, 0, TIMESCALE, total, 0x1_0000, 0x0100_0000, 0, 0]);
    mvhd.extend(words(MATRIX));
    mvhd.extend(words([0, 0, 0, 0, 0, 0, 2]));
    // Flags: enabled and shown.
    let mut tkhd = words([3, 0, 0, 1, 0, total, 0, 0, 0, 0]);
    tkhd.extend(words(MATRIX));
    tkhd.extend(words([w << 16, h << 16]));
    // Language: undetermined.
    let mdhd = words([0, 0, 0, TIMESCALE, total, 0x55C4_0000]);
    let mut hdlr = words([0, 0]);
    hdlr.extend(b"vide");
    hdlr.extend([0; 13]);

    let mut entry = vec![0, 0, 0, 0, 0, 0, 0, 1];
    entry.extend([0; 16]);
    entry.extend(v.width.to_be_bytes());
    entry.extend(v.height.to_be_bytes());
    // 72 dots an inch, one picture a sample, no compressor name, 24 bits of colour.
    entry.extend(words([0x48_0000, 0x48_0000, 0]));
    entry.extend(1u16.to_be_bytes());
    entry.extend([0; 32]);
    entry.extend([0, 24, 0xFF, 0xFF]);
    entry.extend(boxed(&v.config.0, &[v.config.1]));

    let mut stsz = words([0, 0, count]);
    stsz.extend(words(v.samples.iter().map(|s| s.data.len() as u32)));
    let mut stts = words([0, count]);
    stts.extend(words(lengths.iter().flat_map(|l| [1, *l])));
    let keys: Vec<u32> = (1..).zip(v.samples).filter(|(_, s)| s.key).map(|(i, _)| i).collect();
    let mut stss = words([0, keys.len() as u32]);
    stss.extend(words(keys));

    let stbl = boxed(
        b"stbl",
        &[
            &boxed(b"stsd", &[&words([0, 1]), &boxed(&v.entry, &[&entry])]),
            &boxed(b"stts", &[&stts]),
            &boxed(b"stss", &[&stss]),
            // All pictures lie in one chunk.
            &boxed(b"stsc", &[&words([0, 1, 1, count, 1])]),
            &boxed(b"stsz", &[&stsz]),
            &boxed(b"stco", &[&words([0, 1, first])]),
        ],
    );
    let dinf = boxed(b"dinf", &[&boxed(b"dref", &[&words([0, 1]), &boxed(b"url ", &[&words([1])])])]);
    let minf = boxed(b"minf", &[&boxed(b"vmhd", &[&words([1, 0, 0])]), &dinf, &stbl]);
    let mdia = boxed(b"mdia", &[&boxed(b"mdhd", &[&mdhd]), &boxed(b"hdlr", &[&hdlr]), &minf]);
    let trak = boxed(b"trak", &[&boxed(b"tkhd", &[&tkhd]), &mdia]);
    boxed(b"moov", &[&boxed(b"mvhd", &[&mvhd]), &trak])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u32_at(b: &[u8], i: usize) -> usize {
        u32::from_be_bytes(b[i..i + 4].try_into().unwrap()) as usize
    }

    fn find(b: &[u8], kind: &[u8]) -> usize {
        b.windows(4).position(|w| w == kind).unwrap()
    }

    #[test]
    fn the_index_points_at_the_pictures_and_says_how_long_each_is_shown() {
        let samples = [Sample { key: true, at: 0, data: vec![7; 5] }, Sample { key: false, at: 40, data: vec![8; 3] }];
        let f = file(&Video { entry: *b"avc1", config: (*b"avcC", &[1, 2]), width: 640, height: 480, samples: &samples, end: 1040 });
        let first = u32_at(&f, find(&f, b"stco") + 12);
        assert_eq!(&f[first..], [7, 7, 7, 7, 7, 8, 8, 8]);
        let stts = find(&f, b"stts") + 4;
        assert_eq!([8, 12, 16, 20].map(|i| u32_at(&f, stts + i)), [1, 40, 1, 1000]);
        assert_eq!(u32_at(&f, find(&f, b"stss") + 8), 1);
        // The top boxes fill the file.
        let mut at = 0;
        while at < f.len() {
            at += u32_at(&f, at);
        }
        assert_eq!(at, f.len());
    }
}
