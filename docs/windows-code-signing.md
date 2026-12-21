# Windows code signing

Windows release builds can be signed with
[Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/)
(formerly Trusted Signing). An unsigned installer shows Microsoft Defender
SmartScreen's "Windows protected your PC" screen with **Publisher: Unknown
publisher**. On PCs with Smart App Control turned on, Windows blocks it
outright, with no per-app exception.

## How it works

| Piece                                                  | Role                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `electron-builder.json` → `win.sign`                   | Points electron-builder at `config/win-sign.cjs`. `win.signingHashAlgorithms` is `["sha256"]` because Artifact Signing issues SHA-256 signatures only.                                                                                                                                                                                                                                             |
| `config/win-sign.cjs`                                  | Runs `signtool sign /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 /dlib … /dmdf …` for each file electron-builder signs: `Eigent.exe`, the `.exe` files in `app.asar.unpacked`, the NSIS uninstaller and the installer. The installer is signed before its blockmap and `latest.yml` checksum are written, so the update feed matches the signed file. Retries a failed call twice. |
| `scripts/windows-signing/prepare-artifact-signing.ps1` | Downloads SignTool (`Microsoft.Windows.SDK.BuildTools`) and the Artifact Signing dlib (`Microsoft.ArtifactSigning.Client`) from nuget.org at pinned versions and SHA-256, writes `metadata.json`, and exports `WIN_SIGNTOOL_PATH`, `WIN_SIGN_DLIB_PATH` and `WIN_SIGN_METADATA_PATH`.                                                                                                              |
| `scripts/windows-signing/verify-signatures.ps1`        | Fails the job unless the installer, `Eigent.exe` and the `app.asar.unpacked` executables have a valid, timestamped signature. Prints the signer.                                                                                                                                                                                                                                                   |
| `build.yml`, `pre-build.yml`                           | Run the three steps above on the Windows job when the repository variable `ARTIFACT_SIGNING_ACCOUNT_NAME` is set.                                                                                                                                                                                                                                                                                  |

Without that variable nothing changes: the hook logs one warning and the
installer stays unsigned. With it, `WIN_SIGNING_REQUIRED=true` is set, so a
missing tool or a failed signature fails the build instead of shipping an
unsigned installer.

The dlib signs in with `DefaultAzureCredential`. The workflows pass a service
principal through `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
`AZURE_CLIENT_SECRET`. `metadata.json` excludes the other credential sources.
The dlib needs the .NET 10 runtime, so the workflows run
`actions/setup-dotnet` first.

## One-time setup

1. **Azure account.** In an Azure subscription, register the
   `Microsoft.CodeSigning` resource provider and create an Artifact Signing
   account (Basic tier: 5,000 signatures a month; a release build uses fewer
   than ten). Note its region endpoint, for example
   `https://neu.codesigning.azure.net` for North Europe. A wrong region gives
   `403 Forbidden` at signing time.
2. **Identity validation.** Give yourself the _Artifact Signing Identity
   Verifier_ role on the account, then create a **Public Trust** identity
   validation for the organization (legal name, website, company number,
   address). Microsoft reviews it in a few business days. The validated legal
   name is the publisher users see.
3. **Certificate profile.** Create a **Public Trust** certificate profile
   from the validated identity.
4. **Service principal.** Create a Microsoft Entra app registration with a
   client secret. Give it the _Artifact Signing Certificate Profile Signer_
   role on the certificate profile.
5. **GitHub settings** (in each repository that builds Windows releases).
   Repository variables:
   - `ARTIFACT_SIGNING_ENDPOINT`
   - `ARTIFACT_SIGNING_ACCOUNT_NAME`
   - `ARTIFACT_SIGNING_CERTIFICATE_PROFILE`

   Repository secrets:
   - `ARTIFACT_SIGNING_TENANT_ID`
   - `ARTIFACT_SIGNING_CLIENT_ID` (the application ID, not the object ID)
   - `ARTIFACT_SIGNING_CLIENT_SECRET` (the secret's value)

6. **Rotate the client secret** before it expires. An expired secret fails
   the Windows build at the signing step.

## Checking a build

- The _Verify Windows signatures_ step lists every checked file with its
  status and signer.
- On Windows, right-click the installer and open **Properties → Digital
  Signatures**, or run
  `Get-AuthenticodeSignature .\Eigent.Setup.X.Y.Z.exe | Format-List`.
- Install the build, then check the installed `Uninstall Eigent.exe` the same
  way.

## What to expect from SmartScreen

A signature replaces "Unknown publisher" with the organization's name and lets
the installer run under Smart App Control. It does not remove the SmartScreen
prompt right away: Microsoft builds reputation from download history, and
since 2024 OV, EV and Artifact Signing certificates are treated the same.
Signing every release with the same identity lets that reputation carry over
between versions. If prompts persist, submit the signed installer at
<https://www.microsoft.com/wdsi>.

Files that electron-builder does not sign, such as the bundled Python and
other runtime executables under `resources/`, keep their own signatures or
none. Test a signed build on a PC with Smart App Control on before relying on
it there.
