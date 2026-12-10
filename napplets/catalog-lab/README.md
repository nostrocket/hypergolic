# Catalog Lab

Open **Settings → Open Catalog Lab** in a development build. Open independently verified named publications first, then choose **Read catalog** to inspect the applications for the active account. Closed applications with verified local bodies can appear. Apps without roles appear with an empty archetype list.

Select an advertised convention, enter its JSON payload, and choose **Choose handler** or **Use implicit handler**. The Lab uses the public Catalog binding and the pinned SDK’s Intent API. Hypergolic owns the review, cancellation and dispatch result. Opening another account or closing the Lab ends its pending session.

Build the unsigned fixture with `pnpm install --frozen-lockfile` followed by `pnpm verify` in this directory. The pinned Vite plugin recognizes Intent but omits the proposed Catalog domain. The build verifies the generated manifest and adds its declared Catalog requirement. Its single HTML file has SHA-256 `b86aeaf5e8d9ccacb19451ee63b0349d8132bdba2db9ee79d1dab3e1ae0dc6d2`. The aggregate is `e23ab791795c637f14bea3a22d862fbe807a002f7cea3713180230b5ee7252eb`.

[Catalog contract and caller policy](../../docs/catalog.md)
