use serde::{Deserialize, Serialize};

use crate::kaiju::InstallLink;
use crate::settings::Settings;
use crate::{Problem, TitanTree, tmdb};

/// What the setup page may show. The link and the key themselves stay here.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupState {
    pub ready: bool,
    pub kaiju_host: Option<String>,
    pub problem: Option<String>,
}

/// What the viewer typed. An empty field keeps what is saved.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupInput {
    pub install_link: String,
    pub tmdb_key: String,
}

/// What is wrong, beside the field it is about.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupProblems {
    pub install_link: Option<String>,
    pub tmdb_key: Option<String>,
    pub other: Option<String>,
}

impl TitanTree {
    pub fn setup_state(&self) -> SetupState {
        match &*self.settings.lock().unwrap() {
            Ok(saved) => SetupState {
                ready: saved.is_some(),
                kaiju_host: saved
                    .as_ref()
                    .and_then(|s| InstallLink::read(&s.install_link).ok())
                    .map(|link| link.host()),
                problem: None,
            },
            Err(problem) => SetupState {
                ready: false,
                kaiju_host: None,
                problem: Some(problem.to_string()),
            },
        }
    }

    /// Tests both at once and saves them only when both work.
    pub async fn save_setup(&self, input: SetupInput) -> Result<SetupState, SetupProblems> {
        let _saving = self.saving.lock().await;
        let saved = self.settings.lock().unwrap().clone().ok().flatten();
        let (old_link, old_key) = saved.map(|s| (s.install_link, s.tmdb_key)).unzip();
        let link_text = typed_or(input.install_link, old_link);
        let key = typed_or(input.tmdb_key, old_key);

        // Before they are tried: from now on either can turn up anywhere.
        let mut settings = Settings {
            install_link: link_text,
            tmdb_key: key,
        };
        self.notes.hide(settings.secrets());

        let (link, key_check) = tokio::join!(
            async {
                let link = InstallLink::read(&settings.install_link)?;
                link.check(&self.http, &self.notes).await?;
                Ok::<_, Problem>(link)
            },
            async {
                if settings.tmdb_key.is_empty() {
                    return Err(Problem::KeyMissing);
                }
                tmdb::check(&self.http, &self.tmdb, &settings.tmdb_key).await
            }
        );
        let link = match (link, key_check) {
            (Ok(link), Ok(())) => link,
            (link, key) => {
                let link = link.inspect_err(|problem| {
                    self.notes.problem("setup", Some("install link"), *problem);
                });
                let key = key.inspect_err(|problem| {
                    self.notes.problem("setup", Some("TMDB key"), *problem);
                });
                return Err(SetupProblems {
                    install_link: link.err().map(|p| p.to_string()),
                    tmdb_key: key.err().map(|p| p.to_string()),
                    other: None,
                });
            }
        };

        settings.install_link = link.as_str().to_owned();
        self.file.write(&settings).map_err(|p| {
            self.notes.problem("setup", Some("saving"), p);
            SetupProblems {
                other: Some(p.to_string()),
                ..Default::default()
            }
        })?;
        *self.settings.lock().unwrap() = Ok(Some(settings));
        // What was asked with the settings before is of no use now.
        self.once.start_over();
        self.listed.lock().unwrap().clear();
        Ok(self.setup_state())
    }
}

fn typed_or(typed: String, saved: Option<String>) -> String {
    match typed.trim() {
        "" => saved.unwrap_or_default(),
        typed => typed.to_owned(),
    }
}
