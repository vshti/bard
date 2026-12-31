//! The sound of a file as plain samples, in pieces that end where it is quiet: what is written down of a book
//! (`scribe.rs`) is heard piece by piece, and no word may be cut in two.
use std::io::{Read, Seek, SeekFrom};
use symphonia::core::{
    codecs::audio::{AudioDecoder, AudioDecoderOptions},
    errors::Error,
    formats::{FormatReader, SeekMode, SeekTo, TrackType, probe::Hint},
    io::{MediaSource, MediaSourceStream},
    units::{Time, TimeBase},
};

/// Seconds. Longer ones take more memory; in shorter ones fewer words are understood.
const SHORTEST: usize = 18;
const LONGEST: usize = 28;
/// How the loudness is measured: windows a second, and how many are taken together.
const WINDOWS: usize = 100;
const TOGETHER: usize = 20;
/// Seconds. A hole in a file longer than this is an error in its times.
const LONGEST_GAP: u64 = 60;

/// One channel of samples, from this moment of the file on.
pub struct Piece {
    pub from_ms: u64,
    pub rate: u32,
    pub samples: Vec<f32>,
}

impl Piece {
    pub fn to_ms(&self) -> u64 {
        self.from_ms + self.samples.len() as u64 * 1000 / u64::from(self.rate)
    }
}

/// Something that can be read anywhere, and whose length is known.
pub trait Bytes: Send + Sync {
    /// Some bytes from this one on, at least one.
    fn at(&self, from: u64) -> Result<Vec<u8>, String>;
    fn size(&self) -> u64;
}

/// Keeps the last few answers: an MP4's index and its sound lie far apart.
struct Source<B> {
    bytes: B,
    pos: u64,
    kept: Vec<(u64, Vec<u8>)>,
}

const MOST_KEPT: usize = 4;

impl<B: Bytes> Read for Source<B> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.pos >= self.bytes.size() || buf.is_empty() {
            return Ok(0);
        }
        let pos = self.pos;
        let found = self.kept.iter().position(|(from, bytes)| (*from..from + bytes.len() as u64).contains(&pos));
        let i = match found {
            Some(i) => i,
            None => {
                let bytes = self.bytes.at(pos).map_err(std::io::Error::other)?;
                if bytes.is_empty() {
                    return Err(std::io::Error::other("nothing came"));
                }
                if self.kept.len() == MOST_KEPT {
                    self.kept.remove(0);
                }
                self.kept.push((pos, bytes));
                self.kept.len() - 1
            }
        };
        let (from, bytes) = &self.kept[i];
        let rest = &bytes[(pos - from) as usize..];
        let n = rest.len().min(buf.len());
        buf[..n].copy_from_slice(&rest[..n]);
        self.pos += n as u64;
        Ok(n)
    }
}

impl<B: Bytes> Seek for Source<B> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let to = match to {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::End(n) => self.bytes.size().checked_add_signed(n),
            SeekFrom::Current(n) => self.pos.checked_add_signed(n),
        };
        self.pos = to.ok_or(std::io::ErrorKind::InvalidInput)?;
        Ok(self.pos)
    }
}

impl<B: Bytes> MediaSource for Source<B> {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.bytes.size())
    }
}

#[derive(Debug, PartialEq)]
pub enum Unheard {
    /// The bytes didn't come.
    Unread(String),
    /// Nothing that Bard can take apart.
    Unknown(String),
}

impl From<Error> for Unheard {
    fn from(e: Error) -> Self {
        match e {
            Error::IoError(e) if e.kind() != std::io::ErrorKind::UnexpectedEof => Unheard::Unread(e.to_string()),
            e => Unheard::Unknown(e.to_string()),
        }
    }
}

pub struct Sound {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track: u32,
    base: TimeBase,
    rate: u32,
    /// Heard, and not given yet.
    ahead: Vec<f32>,
    /// The moment of the first of them, in samples.
    at: u64,
    over: bool,
}

impl Sound {
    pub fn open(bytes: impl Bytes + 'static, ext: &str, from_ms: u64) -> Result<Self, Unheard> {
        let source = MediaSourceStream::new(Box::new(Source { bytes, pos: 0, kept: Vec::new() }), Default::default());
        let mut hint = Hint::new();
        hint.with_extension(ext);
        let mut format = symphonia::default::get_probe().probe(&hint, source, Default::default(), Default::default())?;
        let unknown = || Unheard::Unknown("no sound".into());
        let track = format.default_track(TrackType::Audio).ok_or_else(unknown)?;
        let params = track.codec_params.as_ref().and_then(|p| p.audio()).ok_or_else(unknown)?;
        let decoder = symphonia::default::get_codecs().make_audio_decoder(params, &AudioDecoderOptions::default())?;
        let rate = params.sample_rate.filter(|r| (8_000..=192_000).contains(r)).ok_or_else(unknown)?;
        let base = track.time_base.or_else(|| TimeBase::try_from_recip(rate)).ok_or_else(unknown)?;
        let track = track.id;
        if from_ms > 0 {
            format.seek(SeekMode::Accurate, SeekTo::Time { time: Time::from_millis_u64(from_ms), track_id: Some(track) })?;
        }
        Ok(Self { format, decoder, track, base, rate, ahead: Vec::new(), at: from_ms * u64::from(rate) / 1000, over: false })
    }

    /// The next piece. None: that was all.
    pub fn next_piece(&mut self) -> Result<Option<Piece>, Unheard> {
        let rate = self.rate as usize;
        while !self.over && self.ahead.len() < LONGEST * rate {
            self.hear()?;
        }
        if self.ahead.is_empty() {
            return Ok(None);
        }
        let end = if self.ahead.len() < LONGEST * rate { self.ahead.len() } else { quietest(&self.ahead, rate) };
        let rest = self.ahead.split_off(end);
        let samples = std::mem::replace(&mut self.ahead, rest);
        let piece = Piece { from_ms: self.at * 1000 / rate as u64, rate: self.rate, samples };
        self.at += end as u64;
        Ok(Some(piece))
    }

    /// One packet more.
    fn hear(&mut self) -> Result<(), Unheard> {
        let packet = match self.format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => {
                self.over = true;
                return Ok(());
            }
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                self.over = true;
                return Ok(());
            }
            Err(e) => return Err(e.into()),
        };
        if packet.track_id != self.track {
            return Ok(());
        }
        let seconds = self.base.calc_time(packet.pts).map_or(0.0, |t| t.as_secs_f64().max(0.0));
        let start = (seconds * f64::from(self.rate)).round() as u64;
        let sound = match self.decoder.decode(&packet) {
            Ok(sound) => sound,
            // A damaged one. Silence takes its place below.
            Err(Error::DecodeError(_)) => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        let channels = sound.num_planes().max(1);
        // Some files name half the rate that they turn out to have.
        let step = (sound.spec().rate() / self.rate).max(1) as usize;
        let mut all: Vec<f32> = Vec::new();
        sound.copy_to_vec_interleaved(&mut all);
        let mut one: Vec<f32> = all.chunks(channels * step).map(|c| c.iter().sum::<f32>() / c.len() as f32).collect();
        // The packet that `from_ms` lies in begins before it.
        if self.ahead.is_empty() && start < self.at {
            one.drain(..(self.at - start).min(one.len() as u64) as usize);
        }
        if one.is_empty() {
            return Ok(());
        }
        let gap = start.saturating_sub(self.at + self.ahead.len() as u64);
        let rate = u64::from(self.rate);
        if gap > rate / 20 && gap < LONGEST_GAP * rate {
            self.ahead.resize(self.ahead.len() + gap as usize, 0.0);
        }
        self.ahead.extend(one);
        Ok(())
    }
}

/// Where to end a piece: at the quietest moment between the shortest and the longest.
fn quietest(samples: &[f32], rate: usize) -> usize {
    let window = rate / WINDOWS;
    let loud: Vec<f32> = samples[SHORTEST * rate..LONGEST * rate].chunks_exact(window).map(|w| w.iter().map(|s| s * s).sum()).collect();
    let mut best = (f32::INFINITY, 0);
    for i in 0..=loud.len() - TOGETHER {
        let sum: f32 = loud[i..i + TOGETHER].iter().sum();
        if sum < best.0 {
            best = (sum, i + TOGETHER / 2);
        }
    }
    SHORTEST * rate + best.1 * window
}
