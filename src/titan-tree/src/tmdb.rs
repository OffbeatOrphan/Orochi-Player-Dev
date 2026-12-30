//! The one place that talks to TMDB.

use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde::de::DeserializeOwned;

use crate::{CHECK_TIME, Problem, TitanTree, read_json};

/// Where TMDB answers.
pub(crate) const TMDB: &str = "https://api.themoviedb.org/3";
/// Size cap on a TMDB JSON answer so a runaway reply cannot fill memory.
const ANSWER_LIMIT: usize = 16 * 1024 * 1024;

/// Where a picture is, at one of the widths TMDB keeps (`w342`, `w1280`). The one place that knows.
pub(crate) fn picture(width: &str, path: Option<String>) -> Option<String> {
    let file = path?.strip_prefix('/')?.to_owned();
    let safe = !file.is_empty()
        && file != "."
        && file != ".."
        && file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    safe.then(|| format!("https://image.tmdb.org/t/p/{width}/{file}"))
}

/// TMDB gives two kinds of key: a short one that goes in the address and a long one that goes in a header.
fn signed(request: RequestBuilder, key: &str) -> Result<RequestBuilder, Problem> {
    if key.starts_with("eyJ") {
        // Header values reject control and non-ASCII bytes before a request is sent.
        if !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Problem::KeyRefused(None));
        }
        Ok(request.bearer_auth(key))
    } else {
        Ok(request.query(&[("api_key", key)]))
    }
}

pub(crate) async fn check(http: &Client, tmdb: &str, key: &str) -> Result<(), Problem> {
    let request = http.get(format!("{tmdb}/configuration"));
    answer(signed(request, key)?).await.map(|_| ())
}

async fn answer(request: RequestBuilder) -> Result<Response, Problem> {
    let answer = request
        .timeout(CHECK_TIME)
        .send()
        .await
        .map_err(|_| Problem::TmdbSilent(None))?;
    let code = Some(answer.status().as_u16());
    match answer.status() {
        status if status.is_success() => Ok(answer),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(Problem::KeyRefused(code)),
        _ => Err(Problem::TmdbSilent(code)),
    }
}

impl TitanTree {
    pub(crate) async fn ask_tmdb<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, Problem> {
        let settings = self.settings.lock().unwrap().clone()?;
        let key = settings.ok_or(Problem::KeyMissing)?.tmdb_key;
        let request = self.http.get(format!("{}{path}", self.tmdb)).query(query);
        let answer = answer(signed(request, &key)?).await?;
        let code = Some(answer.status().as_u16());
        read_json(answer, ANSWER_LIMIT)
            .await
            .ok_or(Problem::TmdbSilent(code))
    }
}
