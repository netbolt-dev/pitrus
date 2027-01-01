# Changelog

## [1.4.0](https://github.com/netbolt-dev/pitrus/compare/v1.3.1...v1.4.0) (2027-01-01)


### Features

* keep a database for less than the others ([#26](https://github.com/netbolt-dev/pitrus/issues/26)) ([14dacd2](https://github.com/netbolt-dev/pitrus/commit/14dacd2226ba2d271d4ab6b5a1acb61567193c50))

## [1.3.1](https://github.com/netbolt-dev/pitrus/compare/v1.3.0...v1.3.1) (2026-12-29)


### Bug Fixes

* stop alerting on an index written during the check ([#24](https://github.com/netbolt-dev/pitrus/issues/24)) ([5e13107](https://github.com/netbolt-dev/pitrus/commit/5e13107e0663091e5c529246f073251f4fcd9a20))

## [1.3.0](https://github.com/netbolt-dev/pitrus/compare/v1.2.0...v1.3.0) (2026-12-28)


### Features

* update each agent from the interface ([#18](https://github.com/netbolt-dev/pitrus/issues/18)) ([b5a89c6](https://github.com/netbolt-dev/pitrus/commit/b5a89c6b1e6b4e4a9619da18d1ca8f4b8ac8cbac))
* update Pitrus from its interface ([#14](https://github.com/netbolt-dev/pitrus/issues/14)) ([60815e4](https://github.com/netbolt-dev/pitrus/commit/60815e4bd1d4393e5cd7415a5bf59295787ced69))
* upload the current segment in pieces, the state under new keys ([#21](https://github.com/netbolt-dev/pitrus/issues/21)) ([715faf3](https://github.com/netbolt-dev/pitrus/commit/715faf3a8389321bc5fd3c68c9f5eba61661a039))


### Bug Fixes

* go on uploading the log when the clock steps back ([#15](https://github.com/netbolt-dev/pitrus/issues/15)) ([e4ea6cf](https://github.com/netbolt-dev/pitrus/commit/e4ea6cf9b1634c65078a65f4f06c5bdd7b60a0e0))
* **web:** keep the database of a protect page left while it loads ([#19](https://github.com/netbolt-dev/pitrus/issues/19)) ([a599f9c](https://github.com/netbolt-dev/pitrus/commit/a599f9ce8d4d261f338eca75de50b76b02c48846))

## [1.2.0](https://github.com/netbolt-dev/pitrus/compare/v1.1.0...v1.2.0) (2026-12-26)


### Features

* let each person choose how they sign in ([#10](https://github.com/netbolt-dev/pitrus/issues/10)) ([31012ea](https://github.com/netbolt-dev/pitrus/commit/31012eae7f95e62a01a5667cb83e00f491301627))
* **server:** give the agents' signing keys back with the rescue file ([31012ea](https://github.com/netbolt-dev/pitrus/commit/31012eae7f95e62a01a5667cb83e00f491301627))
* **web:** add, replace and remove the ways to sign in ([31012ea](https://github.com/netbolt-dev/pitrus/commit/31012eae7f95e62a01a5667cb83e00f491301627))
* **web:** come back with the rescue file after losing every way in ([31012ea](https://github.com/netbolt-dev/pitrus/commit/31012eae7f95e62a01a5667cb83e00f491301627))
* **web:** guide the first visit through five steps saved one by one ([31012ea](https://github.com/netbolt-dev/pitrus/commit/31012eae7f95e62a01a5667cb83e00f491301627))

## [1.1.0](https://github.com/netbolt-dev/pitrus/compare/v1.0.1...v1.1.0) (2026-12-24)


### Features

* open the keys at the sign-in, or at each gesture ([#6](https://github.com/netbolt-dev/pitrus/issues/6)) ([ef4b6bd](https://github.com/netbolt-dev/pitrus/commit/ef4b6bd9eef07f74cd79f40ffe0aa593afdd1433))
* **web:** rename a protected database on the platform ([ef4b6bd](https://github.com/netbolt-dev/pitrus/commit/ef4b6bd9eef07f74cd79f40ffe0aa593afdd1433))
* **web:** tell databases of the same name apart by their place ([ef4b6bd](https://github.com/netbolt-dev/pitrus/commit/ef4b6bd9eef07f74cd79f40ffe0aa593afdd1433))

## [1.0.1](https://github.com/netbolt-dev/pitrus/compare/v1.0.0...v1.0.1) (2026-12-24)


### Bug Fixes

* **web:** show the passphrase in front of the window that asks for it ([#2](https://github.com/netbolt-dev/pitrus/issues/2)) ([ddff897](https://github.com/netbolt-dev/pitrus/commit/ddff897317d7a42655a0895c363f079e1e54427f))

## 1.0.0 (2026-12-24)


### Features

* **platform-dokploy:** support Dokploy v0.31.13 ([b5136eb](https://github.com/netbolt-dev/pitrus/commit/b5136ebcfd414fe4b70d8b8334dd850f0682df2c))
* restore the PostgreSQL databases of Dokploy to the minute ([cd98de4](https://github.com/netbolt-dev/pitrus/commit/cd98de4b93c0863d9093af98eeda00b78a4fe7cb))
