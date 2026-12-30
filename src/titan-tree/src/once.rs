//! The same thing asked for twice at once is fetched once.

use std::any::Any;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};

use tokio::sync::OnceCell;

use crate::{Problem, TitanTree};

type Fetch<T> = OnceCell<Result<T, Problem>>;

#[derive(Default)]
pub(crate) struct Once(Mutex<HashMap<String, Weak<dyn Any + Send + Sync>>>);

impl Once {
    /// The fetch of `name` under way, or a new one. It is forgotten when the last who waits for it is done.
    pub fn fetch<T: Send + Sync + 'static>(&self, name: &str) -> Arc<Fetch<T>> {
        let mut under_way = self.0.lock().unwrap();
        under_way.retain(|_, fetch| fetch.strong_count() > 0);
        let running = under_way.get(name).and_then(Weak::upgrade);
        if let Some(fetch) = running.and_then(|fetch| fetch.downcast().ok()) {
            return fetch;
        }
        let fetch = Arc::new(Fetch::<T>::new());
        let known: Arc<dyn Any + Send + Sync> = fetch.clone();
        under_way.insert(name.to_owned(), Arc::downgrade(&known));
        fetch
    }

    /// Whether `fetch` is still the one that others who ask for `name` share.
    pub fn is_shared<T>(&self, name: &str, fetch: &Arc<Fetch<T>>) -> bool {
        let under_way = self.0.lock().unwrap();
        let shared = under_way.get(name).map(|known| known.as_ptr().cast());
        shared == Some(Arc::as_ptr(fetch).cast::<()>())
    }

    /// Whoever asks from now on shares nothing with what is under way.
    pub fn start_over(&self) {
        self.0.lock().unwrap().clear();
    }
}

impl TitanTree {
    /// Fetches `name` once however many ask, and saves the answer under it.
    pub(crate) async fn fetch_and_save<T>(
        &self,
        name: &str,
        fetch: impl Future<Output = Result<T, Problem>>,
    ) -> Result<T, Problem>
    where
        T: Clone + serde::Serialize + Send + Sync + 'static,
    {
        let shared = self.once.fetch::<T>(name);
        let answer = shared.get_or_init(|| async {
            let answer = fetch.await;
            if let Ok(answer) = &answer {
                self.saved.put(name, answer);
            }
            answer
        });
        answer.await.clone()
    }
}
