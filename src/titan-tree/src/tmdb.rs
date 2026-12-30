//! The one place that talks to TMDB.

use reqwest::{Client, RequestBuilder, StatusCode};

use crate::{CHECK_TIME, Problem};

/// Where TMDB answers.
pub const TMDB: &str = "https://api.themoviedb.org/3";

/// TMDB gives two kinds of key: a short one that goes in the address and a long one that goes in a header.
fn signed(request: RequestBuilder, key: &str) -> RequestBuilder {
    if key.starts_with("eyJ") {
        request.bearer_auth(key)
    } else {
        request.query(&[("api_key", key)])
    }
}

pub(crate) async fn check(http: &Client, tmdb: &str, key: &str) -> Result<(), Problem> {
    let answer = signed(http.get(format!("{tmdb}/configuration")), key)
        .timeout(CHECK_TIME)
        .send()
        .await
        .map_err(|_| Problem::TmdbSilent)?;
    match answer.status() {
        status if status.is_success() => Ok(()),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(Problem::KeyRefused),
        _ => Err(Problem::TmdbSilent),
    }
}
