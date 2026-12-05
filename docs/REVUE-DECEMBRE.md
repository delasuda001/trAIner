# Revue de fin de cycle (4 déc. 2026)

Quatre revues Opus en lecture seule ont été lancées sur une copie des données. Les quatre sont rendues : qualité du coach, revue visuelle, robustesse et hébergement.

## Corrigé (branche `claude/project-thread-9bce8s`, pas encore en prod)

- Les séries en échec (réseau, 429) sont retentées une fois par heure sur 30 jours. Avant, elles restaient en échec pour toujours.
- La reprise de la synchro couvre 14 jours au lieu de 3 : une course synchronisée en retard n'était jamais importée.
- Un échec du bien-être ou du profil ne fait plus échouer toute la synchro. Il est journalisé comme avertissement.
- Garmin : `Retry-After` est plafonné à 30 s. La pagination est plafonnée à 200 pages et s'arrête si une page se répète.
- Coach : chaque appel en cours réserve son estimation dans le contrôle des plafonds. Avant, 30 demandes lancées ensemble passaient toutes.
- Chat : les jugements d'état (« tu es en forme », « pas au top », « signe de fatigue ») sont maintenant refusés par le garde-fou, comme dans les analyses. Une réponse du chat franchissait la frontière médicale.

- Visuel : la signature du coach ne fait plus déborder la bulle du chat sur téléphone ; la croix et les flèches de la carte jaune sont lisibles en sombre ; sur téléphone, la colonne « Vitesse relative » des laps disparaît pour laisser voir l'allure et la FC ; le bouton « Refaire mes analyses… » ne déborde plus ; la colonne « Jugement » du bilan passe à la ligne ; « ? » insécables sur les cartes de forme ; « touche ou survole » sur les courbes.

## Revue visuelle : reste à faire (captures du profil admin et d'un invité en « voir comme »)

Priorités :

1. **Chiffres qui se contredisent entre les cartes** (moteur, en test d'abord) : plus longue sortie, volume hebdomadaire (fenêtres différentes non indiquées), sorties par semaine, seuil FC et bornes de FC arrondies différemment d'une carte à l'autre ; progression +10 % ou +2 km par semaine, fourchettes d'allure dans des ordres différents.
2. **Accueil trop long sur téléphone** (environ 8 écrans) : forme et récupération en une ligne de 4 pastilles, volume et intensité réunis dans le calendrier, « Dernière séance » remontée.
3. **Verdict des footings** : « En dessous de tes repères » décourage sur un footing réussi en Z2 ; juger le respect de la zone, pas l'allure à FC égale (rejoint la revue du coach, point 5).
4. **Carte jaune** : contrainte de semaine écrite deux fois et par exclusion (« pas mercredi ni jeudi… ») au lieu des jours permis ; ligne « Prochaine fois » en double (données puis phrase) ; hauteur imposée par l'option la plus longue.
5. **Séance en 3 niveaux** : verdict et 3 chiffres, puis comparables et laps, puis dynamique, zones et contexte repliés (la dynamique n'apporte rien sous un seuil d'écart).
6. **Jauge des invités** : « questions possibles aujourd'hui : N » plutôt que « Abonnement de Bastien : à ménager ».
7. Mineurs : champ Objectif sur une ligne (texte tronqué), paragraphe de méthode très technique en tête de « Où tu en es », titre de séance coupé au milieu d'une durée, étiquette Z4 absente de la courbe FC.

## Qualité du coach : constats (relecture Opus de tous les profils)

Les défauts viennent surtout du moteur et des données envoyées, pas du modèle. Opus refait mieux certaines séances (2,6 fois le coût, 20 s), mais garde les mêmes refrains.

1. **Données aberrantes et courses non reconnues.** Une séance dont la durée enregistrée est incohérente avec sa distance est classée « récupération » ; un semi en compétition est jugé face à des footings, sans être reconnu comme une course. Il faut un contrôle de cohérence distance/durée avant l'appel et un format « course » comparé aux courses.
2. **Sorties qui se contredisent.** Allure facile différente entre l'analyse et le conseil du jour ; cible du chat différente de celle de l'analyse ; levier « seuil » contre plan « VO2max » ; FC déclarée non fiable puis réutilisée. Il faut une seule source pour l'allure facile et un indicateur de fiabilité de la FC propagé partout.
3. **Lien à l'objectif en refrain.** « Ne touche pas ton levier », « 1,3 sortie par semaine pour un repère de 3 » à chaque séance, chez tous. Ne l'envoyer que s'il a changé, jamais comme reproche sur un footing.
4. **« Rien à corriger » à côté d'un écart signalé** (plusieurs profils).
5. **Zones invraisemblables.** Zones en % de FC max nettement plus basses que la FC seuil mesurée par la montre : des footings faciles sont reprochés à tort. Une progression invraisemblable à FC égale est présentée comme nette.
6. **Étiquettes trompeuses du moteur.** `derive_cardiaque` mesure la perte d'allure à FC égale, pas une dérive de la FC ; l'étiquette « FC du capteur probablement faussée » (`verdict.ts`) masque des explications visibles dans les signaux du matin.
7. **Répétitions dans le conseil du jour.** Même phrase de progression chaque jour ; même séance de qualité reproposée six fois de suite quand elle n'est pas faite ; « finis aussi facile que tu as commencé » chez tout le monde.
8. **Remplissage.** Charge et VFC récitées, indicateurs de foulée cités « sans lecture particulière », « tes séances comparables ».
9. **Multisport ignoré.** Pour un objectif de triathlon, la natation et le vélo n'apparaissent nulle part.

Petits correctifs restants proposés : interdire « séances comparables », la température et « ne touche pas ton levier » ; consigne « si rien à corriger, aucun écart signalé » ; renommer `derive_cardiaque` ; DEJA_DIT du conseil du jour sur 3 conseils ; cible chiffrée de la séance dans le chat. Ils changent les consignes : à passer au banc d'évaluation avant la prod.

## Robustesse : reste à faire

### Gravité moyenne

- **Blocage général des connexions.** 20 échecs par heure bloquent toutes les connexions par code. Les liens d'invitation en sont maintenant exemptés (corrigé) ; reste à bloquer par prénom plutôt que pour tout le site.
- **Codes invités trop courts.** Les codes à 6 chiffres donnent environ 3 % de chances par mois d'être devinés, et le freinage repart de zéro à chaque redémarrage. Correctif : codes de 8 à 10 caractères, échecs gardés dans le registre.
- **Objectif vidé** : corrigé, un corps incomplet est refusé (400).
- **Activités supprimées.** Une activité supprimée sur Garmin reste comptée dans les volumes.

### Gravité faible

- **Types d'activité.** `ultra_run`, `virtual_run` et `obstacle_run` sont classés « autre ».
- **Calculs de séance.** `speedPerBeat` vaut l'infini si la FC est inférieure ou égale à la FC de repos. Sur tapis sans capteur, la vitesse vaut 0 au lieu de rester vide.
- **Contrôle des saisies.** `eventDate` n'est pas vérifiée.
- **Connexion.** Le temps de réponse trahit les prénoms qui existent.
- **Protections web.** Pas d'en-têtes de sécurité ni de contrôle d'Origin sur les écritures.
- **Retours.** Pas de limite de fréquence.
- **« Voir comme ».** Le cache hors ligne garde les pages de l'invité sur l'appareil de Bastien.

### Tests à ajouter

1. Appels coach en parallèle.
2. Reprise des séries en échec.
3. Contrôle d'accès des routes et du proxy.
4. Client Garmin (429, pagination).
5. Synchro partielle.

## Hébergement hors du Mac

### Coût

- **Consommation réelle mesurée :** 6,18 $ au tarif API du 16 novembre au 4 décembre, soit environ 9 $ par mois.
- **Estimation au tarif API :** 5 à 20 $ par mois. Les scénarios vont de Bastien seul à Bastien avec 3 invités, le bilan et le banc Opus.
- **Prompt caching :** il ne fait gagner que 5 à 15 %.
- **Crédits Max :** les crédits API inclus dans l'abonnement Max couvriraient tout. À vérifier.

### Installation proposée

- **Serveur :** OVHcloud VPS-2 au Canada (4 vCores, 8 Go, environ 12 $ par mois).
- **Exploitation :** l'app tourne sous systemd, avec `TZ=America/Toronto`.
- **Sauvegardes :** Litestream vers Backblaze B2.
- **Accès :** Tailscale Funnel garde le même nom de machine, donc les invités n'ont pas à se reconnecter.

### Changements de code (5 à 7 jours)

- **Client coach :** client direct de l'API Messages à la place de l'Agent SDK.
- **Garde de quota :** un budget en dollars à la place de la garde de l'abonnement.
- **Synchro :** une synchro planifiée de tous les profils.
- **Planification :** systemd à la place de launchd.

### Raison de fond

La documentation de l'Agent SDK n'autorise pas de servir des tiers avec l'abonnement claude.ai. Changer l'ADR-009 est une décision de Bastien.
