import layerUtils from "/opt/nodejs/utils.js";
import knex from "/opt/nodejs/db.js";
import DatabaseTableConstants from "/opt/nodejs/DatabaseTableConstants.js";
import { OAuth2Client } from "google-auth-library";
import Utils from "./utils.js";

let googleOAuth2Client;

const initializeGoogleOAuthClient = async () => {
    const clientId = await layerUtils.getGoogleClientId();
    const clientSecret = await layerUtils.getGoogleClientSecret();
    googleOAuth2Client = new OAuth2Client(clientId, clientSecret, "postmessage");
};

const getAccessTokenFromRefreshToken = async (refreshToken) => {
    googleOAuth2Client.setCredentials({ refresh_token: refreshToken });
    const { credentials } = await googleOAuth2Client.refreshAccessToken();
    return credentials.access_token;
};

const fetchValidGoogleAccessToken = async (account_id, organization_id) => {
    const googleCred = await knex(DatabaseTableConstants.GOOGLE_CREDENTIALS_TABLE)
        .where({ organization_id, sub: account_id })
        .first();

    if (!googleCred) {
        throw new Error(`Missing Google credentials for org ${organization_id}, account ${account_id}`);
    }

    const refreshToken = await layerUtils.decryptGoogleToken(googleCred.google_refresh_token);
    console.log(`Obtained refresh token for account ${account_id}`);

    return await getAccessTokenFromRefreshToken(refreshToken);
};

export const handler = async (event) => {
    console.log(`🚀 Create AI Schedule Posts Event: ${JSON.stringify(event)}`);
    
    if (!googleOAuth2Client) {
        await initializeGoogleOAuthClient();
    }

    try {
        const { account_id, gmb_id, organization_id, schedule_id } = event.detail || event;

        if (!schedule_id || !gmb_id || !account_id || !organization_id) {
            throw new Error('Missing required parameters: account_id, gmb_id, organization_id, schedule_id');
        }

        console.log(`Fetching Google access token for account ${account_id}`);
        const googleAccessToken = await fetchValidGoogleAccessToken(account_id, organization_id);
        if (!googleAccessToken) {
            throw new Error(`Failed to obtain Google access token for account ${account_id}`);
        }

        const scheduleData = await Utils.fetchScheduleFromDatabase(schedule_id, gmb_id);

        let mediaData = [];
        if (!scheduleData.without_image) {
            console.log(`Fetching media data for GMB ${gmb_id}`);
            mediaData = await Utils.fetchMediaFromDatabase(gmb_id);
        }

        const gmbData = await Utils.fetchGmbDataFromDatabase(gmb_id);

        console.log("Creating LocalPostInstance using AI...");
        const { localPostInstance } = await Utils.createLocalPostInstance(scheduleData, gmbData, mediaData);

        console.log("Posting LocalPostCreateInstance to Google API");

        const uploadedPost = await Utils.createLocalPost(account_id, gmb_id, localPostInstance, googleAccessToken);
        const newPostId = uploadedPost.name.split("/").pop();
        
        console.log(`✅ Post created successfully:`, uploadedPost.name);

        await knex.transaction(async (trx) => {
            await Utils.createPostInDatabase(trx, gmb_id, uploadedPost);

            // Save new media from uploadedPost
            if (uploadedPost.media && uploadedPost.media.length > 0) {
                await Utils.saveNewMedia(trx, gmb_id, newPostId, uploadedPost.media);
            }

            console.log("Updating schedule post count.");
            await trx(DatabaseTableConstants.SCHEDULE_POST_TABLE)
                .where({ id: schedule_id, gmb_id })
                .increment('post_count', 1);
        });

        console.log('✅ Database updated successfully.');

        console.log(`🎉 Successfully processed scheduled post with id: ${newPostId}`);
        
        return {
            statusCode: 200,
            body: JSON.stringify({
                message: 'Post scheduled successfully',
                gmbPostName: uploadedPost.name
            })
        };

    } catch (error) {
        console.error(`❌ Error processing scheduled post:`, error);
        console.error(error);
        
        return {
            statusCode: 500,
            body: JSON.stringify({
                message: 'Failed to process scheduled post',
                error: error.message
            })
        };
    }
};
