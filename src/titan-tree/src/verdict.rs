//! The one place that decides what a video's course means: a Place to keep, Watched, a Flatline or a Fail.
//! The words are in `GLOSSARY.md`.

use serde::Serialize;

/// From this much of a title on it is Watched: what is left is the credits.
const WATCHED: f64 = 0.95;

/// A copy with less than this much of the length known before is only a piece of the title.
const WHOLE: f64 = 0.75;

/// A jump this close to the end, in seconds, has no picture left to show.
const NOTHING_LEFT: f64 = 1.0;

/// Where the viewer stopped in a title. Both in seconds.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Place {
    pub at: f64,
    pub of: f64,
}

/// What is known of a video that plays. All in seconds.
#[derive(Clone, Copy, Default)]
pub(crate) struct Course {
    /// The Place it started from.
    pub before: Option<Place>,
    pub length: Option<f64>,
    /// The last picture shown while it played.
    pub shown: Option<f64>,
    /// Where it was sent since then, and does not play on from yet.
    pub jump: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Now {
    /// It plays, or the viewer closed it.
    Open,
    /// It came to its end, or the copy stops there.
    Ended,
    /// `mpv` could not go on with it.
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Verdict {
    /// Nothing to keep yet.
    Nothing,
    Place(Place),
    Watched,
    /// The viewer is told. The Place is kept when there is a new one.
    Flatline(Option<Place>),
    /// The viewer is told when it stops. What was kept before stays.
    Fail,
}

impl Course {
    /// Starting from a Place is a jump to it.
    pub fn from(before: Option<Place>) -> Self {
        Self {
            before,
            jump: before.map(|place| place.at),
            ..Self::default()
        }
    }

    pub fn verdict(&self, now: Now) -> Verdict {
        let Some(of) = self.length else {
            return if now == Now::Open {
                Verdict::Nothing
            } else {
                Verdict::Fail
            };
        };
        if self.before.is_some_and(|before| of < before.of * WHOLE) {
            return Verdict::Fail;
        }
        let late = |at: f64| at >= of * WATCHED;
        // A jump counts for nothing until the video plays on from there, unless it went to where nothing is left.
        if now == Now::Ended && self.jump.is_some_and(|to| to >= of - NOTHING_LEFT) {
            return Verdict::Watched;
        }
        match (now, self.shown) {
            // `mpv` can stand at the end of what there is of a broken copy.
            (Now::Failed, Some(at)) if late(at) => Verdict::Flatline(None),
            (_, Some(at)) if late(at) => Verdict::Watched,
            (Now::Open, Some(at)) => Verdict::Place(Place { at, of }),
            (Now::Open, None) => Verdict::Nothing,
            (_, at) => Verdict::Flatline(at.map(|at| Place { at, of })),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Now::{Ended, Failed, Open};
    use super::Verdict::{Fail, Flatline, Nothing, Watched};
    use super::{Course, Now, Place, Verdict};

    #[test]
    fn every_course_has_its_verdict() {
        let place = |at, of| Verdict::Place(Place { at, of });
        let flatline = |at, of| Flatline(Some(Place { at, of }));
        let half = Some((2700.0, 5400.0));
        // The Place before, the length, the last picture, a jump since then, how it stands, the verdict.
        type Case = (
            Option<(f64, f64)>,
            Option<f64>,
            Option<f64>,
            Option<f64>,
            Now,
            Verdict,
        );
        #[rustfmt::skip]
        let cases: &[Case] = &[
            // It plays, or the viewer closes it.
            (None, None,         None,         None,         Open,   Nothing),
            (None, Some(9000.0), None,         None,         Open,   Nothing),
            (None, Some(9000.0), Some(4000.0), None,         Open,   place(4000.0, 9000.0)),
            (None, Some(9000.0), Some(8549.0), None,         Open,   place(8549.0, 9000.0)),
            (None, Some(9000.0), Some(8550.0), None,         Open,   Watched),
            (half, Some(5400.0), Some(10.0),   None,         Open,   place(10.0, 5400.0)),
            (half, Some(5400.0), None,         None,         Open,   Nothing),
            // It comes to its end, or breaks.
            (None, Some(9000.0), Some(8999.0), None,         Ended,  Watched),
            (None, Some(9000.0), Some(4000.0), None,         Ended,  flatline(4000.0, 9000.0)),
            (None, Some(9000.0), Some(4000.0), None,         Failed, flatline(4000.0, 9000.0)),
            (None, Some(9000.0), Some(8700.0), None,         Failed, Flatline(None)),
            // A jump counts only once it plays on from there.
            (None, Some(9000.0), Some(10.0),   Some(4000.0), Open,   place(10.0, 9000.0)),
            (None, Some(9000.0), Some(10.0),   Some(4000.0), Ended,  flatline(10.0, 9000.0)),
            (None, Some(9000.0), Some(10.0),   Some(8700.0), Open,   place(10.0, 9000.0)),
            (None, Some(9000.0), Some(10.0),   Some(8700.0), Ended,  flatline(10.0, 9000.0)),
            (None, Some(9000.0), Some(10.0),   Some(8700.0), Failed, flatline(10.0, 9000.0)),
            (None, Some(9000.0), None,         Some(8700.0), Ended,  Flatline(None)),
            (None, Some(9000.0), Some(8600.0), Some(8700.0), Ended,  Watched),
            (None, Some(9000.0), Some(8700.0), Some(10.0),   Open,   Watched),
            // Past the end there is no picture to wait for.
            (None, Some(9000.0), Some(10.0),   Some(9000.0), Ended,  Watched),
            (None, Some(9000.0), Some(10.0),   Some(9000.0), Failed, flatline(10.0, 9000.0)),
            (None, Some(9000.0), Some(10.0),   Some(9000.0), Open,   place(10.0, 9000.0)),
            // No video, or only a piece of the title.
            (None, None,         None,         None,         Ended,  Fail),
            (half, None,         None,         None,         Failed, Fail),
            (half, Some(120.0),  None,         None,         Failed, Fail),
            (half, Some(2.0),    Some(2.0),    None,         Failed, Fail),
            (half, Some(2.0),    Some(2.0),    None,         Ended,  Fail),
            (half, Some(3000.0), Some(2990.0), None,         Ended,  Fail),
            (half, Some(4049.0), Some(4049.0), None,         Open,   Fail),
            (Some((60.0, 5400.0)), Some(120.0), Some(120.0), None, Ended, Fail),
            // Long enough to be the title, and broken.
            (half, Some(5400.0), None,         None,         Failed, Flatline(None)),
            (half, Some(4500.0), Some(4500.0), None,         Failed, Flatline(None)),
            (None, Some(2.0),    Some(2.0),    None,         Failed, Flatline(None)),
            // Another cut, or a broken copy, that ends before the Place it starts from.
            (Some((8700.0, 9300.0)), Some(8650.0), None, None, Ended, Watched),
            (Some((4920.0, 5400.0)), Some(4200.0), None, None, Failed, Flatline(None)),
        ];
        for &(before, length, shown, jump, now, verdict) in cases {
            let start = Course::from(before.map(|(at, of)| Place { at, of }));
            let course = Course {
                length,
                shown,
                // A picture ends the jump it started with.
                jump: jump.or(start.jump.filter(|_| shown.is_none())),
                ..start
            };
            assert_eq!(
                course.verdict(now),
                verdict,
                "{before:?} {length:?} {shown:?} {jump:?} {now:?}"
            );
        }
    }
}
