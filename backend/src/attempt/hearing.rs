use std::sync::{Mutex, PoisonError};

use earshot::{Detector, FRAME_SIZE};
use serde::Serialize;
use tauri::{
    State,
    ipc::{InvokeBody, Request},
};

const SAMPLE_RATE: usize = 16_000;
const FRAME_MS: usize = 1_000 * FRAME_SIZE / SAMPLE_RATE;
/// Two seconds. The page sends far less at once.
const MAX_SAMPLES: usize = 2 * SAMPLE_RATE;
/// Speech scores above 0.9 most of the time. Bursts of hiss and sirens reach 0.7 often, 0.8 rarely.
const VOICE: f32 = 0.8;
const LEAST: f32 = -100.0;

/// Tells voices from other sound. It keeps a fraction of a second, and only in memory.
#[derive(Default)]
pub struct Ear(Mutex<Detector>);

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heard {
    voice_ms: usize,
    /// Decibels below the loudest possible sound, for the middle one of all frames by loudness.
    /// Short clicks, such as typing, do not raise it.
    level: f32,
    /// A muted microphone gives zeros. In a quiet room there is always some noise.
    silent: bool,
}

fn level(samples: &[i16]) -> f32 {
    let sum: f64 = samples
        .iter()
        .map(|sample| (f64::from(*sample) / f64::from(i16::MAX)).powi(2))
        .sum();
    let mean = sum / samples.len().max(1) as f64;
    ((10.0 * mean.log10()) as f32).max(LEAST)
}

fn check(detector: &mut Detector, samples: &[i16]) -> Heard {
    let frames = samples.as_chunks::<FRAME_SIZE>().0;
    let voiced = frames
        .iter()
        .filter(|frame| detector.predict(frame.as_slice()).as_f32() > VOICE)
        .count();
    let mut levels: Vec<_> = frames.iter().map(|frame| level(frame)).collect();
    levels.sort_by(f32::total_cmp);
    Heard {
        voice_ms: voiced * FRAME_MS,
        level: levels.get(levels.len() / 2).copied().unwrap_or(LEAST),
        silent: samples.iter().all(|sample| *sample == 0),
    }
}

/// Forgets what was heard before a pause.
#[tauri::command]
pub fn start_listening(ear: State<'_, Ear>) {
    let mut detector = ear.0.lock().unwrap_or_else(PoisonError::into_inner);
    detector.reset();
}

/// Checks 16-bit mono sound at 16 kHz.
#[tauri::command]
pub fn hear(request: Request<'_>, ear: State<'_, Ear>) -> Result<Heard, ()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(());
    };
    let (samples, rest) = bytes.as_chunks::<2>();
    if !rest.is_empty() || samples.is_empty() || samples.len() > MAX_SAMPLES {
        return Err(());
    }
    let samples: Vec<_> = samples.iter().copied().map(i16::from_le_bytes).collect();
    let mut detector = ear.0.lock().unwrap_or_else(PoisonError::into_inner);
    Ok(check(&mut detector, &samples))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn level_is_relative_to_the_loudest_sound() {
        assert_eq!(level(&[0; 512]), LEAST);
        assert_eq!(level(&[]), LEAST);
        assert!(level(&[i16::MAX; 512]).abs() < 0.1);
        assert!((level(&[i16::MAX / 10; 512]) + 20.0).abs() < 0.1);
    }

    #[test]
    fn silence_hiss_hum_and_clicks_are_not_voices() {
        let mut seed = 1_u32;
        let mut noise = move || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) as i16
        };
        let hiss: Vec<_> = (0..MAX_SAMPLES).map(|_| noise() / 8).collect();
        let hum: Vec<_> = (0..MAX_SAMPLES)
            .map(|at| {
                ((at as f32 * 50.0 * std::f32::consts::TAU / 16_000.0).sin() * 6_000.0) as i16
            })
            .collect();
        let clicks: Vec<_> = (0..MAX_SAMPLES)
            .map(|at| if at % 4_000 < 40 { noise() / 2 } else { 0 })
            .collect();
        let bursts: Vec<_> = (0..MAX_SAMPLES)
            .map(|at| if at % 8_000 < 5_600 { noise() / 2 } else { 0 })
            .collect();
        for (name, sound) in [
            ("silence", vec![0; MAX_SAMPLES]),
            ("hiss", hiss),
            ("hum", hum),
            ("clicks", clicks),
            ("bursts", bursts),
        ] {
            let heard = check(&mut Detector::default(), &sound);
            // The page asks for a whole second of voice in this time.
            assert!(heard.voice_ms < 800, "{name}: {heard:?}");
            assert_eq!(heard.silent, name == "silence");
            assert_eq!(heard.level < -60.0, ["silence", "clicks"].contains(&name));
        }
    }
}
