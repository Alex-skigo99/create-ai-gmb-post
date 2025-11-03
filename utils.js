import knex from "/opt/nodejs/db.js";
import DatabaseTableConstants from "/opt/nodejs/DatabaseTableConstants.js";
import { S3Client, GetObjectCommand, DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import axios from "axios";
import AiUtils from "./aiUtils";

const s3Client = new S3Client({ region: "us-east-2" });

const GMB_MEDIA_BUCKET = "renew-local-gmb-location-media";
const PRE_SIGNED_URL_EXPIRY_TIME = 3600;

class Utils {
    static getLocalPostCreateUrl(accountId, locationId) {
        return `https://mybusiness.googleapis.com/v4/accounts/${accountId}/locations/${locationId}/localPosts`;
    }

    static async fetchScheduleFromDatabase(schedule_id, gmb_id) {
        const scheduleData = await knex(DatabaseTableConstants.GMB_SCHEDULE_TABLE)
            .where({ id: schedule_id, gmb_id })
            .first();
        
        if (!scheduleData) {
            throw new Error(`Schedule not found: ${schedule_id} for GMB: ${gmb_id}`);
        }
        console.log("Fetched schedule data:", scheduleData);

        return scheduleData;
    }

    static async fetchMediaFromDatabase(gmb_id) {
        const mediaData = await knex(DatabaseTableConstants.GMB_MEDIA_TABLE)
            .where({ gmb_id });
        
        console.log(`Fetched ${mediaData.length} media items for GMB ${gmb_id}`);
        
        return mediaData || [];
    }

    static async selectPhotoForPost(mediaData) {
        if (!mediaData || mediaData.length === 0) {
            return null;
        }
        
        const photoCount = mediaData.length;
        const selectedIndex = Math.floor(Math.random() * photoCount);
        const selectedPhotoKey = `${mediaData[selectedIndex].gmb_id}/${mediaData[selectedIndex].id}`;
        
        console.log(`Selected photo for post: ${selectedPhotoKey}`);

        return Utils.getSignedUrlForS3Object(selectedPhotoKey);
    }

    static async fetchGmbDataFromDatabase(gmb_id) {
        const gmbData = await knex(DatabaseTableConstants.GMB_LOCATION_TABLE)
            .where({ id: gmb_id })
            .select("business_name", "primary_category", "additional_categories", "description")
            .first();
        if (!gmbData) {
            throw new Error(`GMB data not found for GMB ID: ${gmb_id}`);
        }
        console.log("Fetched GMB data:", gmbData);
        
        return gmbData;
    }

    static async createSummaryUsingAi(gmbData, scheduleData) {
        const topics = scheduleData.topics;
        let topic = "";

        if (topics && topics.length > 0) {
            const topicCount = topics.length;
            const selectedIndex = Math.floor(scheduleData.post_count % topicCount);
            topic = topics[selectedIndex];
        }

        const summary = AiUtils.getPostText(
            gmbData.business_name,
            gmbData.primary_category,
            gmbData.additional_categories,
            gmbData.description,
            topic,
            scheduleData.description
        );

        return summary;
    }

    static async createLocalPostInstance(scheduleData, gmbData, mediaData) {

        const summary = await Utils.createSummaryUsingAi(gmbData, scheduleData);

        const localPostInstance = {
            topicType: "STANDARD",
            languageCode: "en-US",
            summary,
        };

        const selectedPhotoUrl = await Utils.selectPhotoForPost(mediaData);

        if (selectedPhotoUrl) {
            localPostInstance.media = [{ url: selectedPhotoUrl , mediaFormat: "PHOTO" }];
        }

        return localPostInstance;
    }

    static async createLocalPost(accountId, locationId, localPostInstance, googleAccessToken) {
        const locationPostCreateUrl = Utils.getLocalPostCreateUrl(accountId, locationId);

        const postRes = await axios.post(locationPostCreateUrl, localPostInstance, {
            headers: {
                Authorization: `Bearer ${googleAccessToken}`,
            },
        });
        
        return postRes.data;
    }

    static async getSignedUrlForS3Object(key, bucketName = GMB_MEDIA_BUCKET) {
        try {
            const command = new GetObjectCommand({ Bucket: bucketName, Key: key });
            const signedUrl = await getSignedUrl(
                s3Client,
                command,
                { expiresIn: PRE_SIGNED_URL_EXPIRY_TIME }
            );
            return signedUrl;
        } catch (error) {
            throw new Error(`Failed to get signed URL for S3 object: ${error.message}`);
        }
    }

    static async createPostInDatabase(trx, gmb_id, post) {
        try {
            console.log(`Creating post in database for GMB ${gmb_id} with post data ${post}`);

            await trx(DatabaseTableConstants.GMB_POST_TABLE)
                .insert({
                    id: post.name.split("/").pop(),
                    gmb_id: gmb_id,
                    languageCode: post.languageCode ?? "en-US",
                    summary: post.summary ?? "Empty post",
                    callToAction_url: post.callToAction?.url ?? null,
                    callToAction_type: post.callToAction?.actionType ?? null,
                    createTime: post.createTime ?? null,
                    updateTime: post.updateTime ?? null,
                    event_title: post.event?.title ?? null,
                    event_schedule: post.event?.schedule ?? null,
                    state: post.state ?? null,
                    searchUrl: post.searchUrl ?? null,
                    topicType: post.topicType ?? null,
                    alertType: post.alertType ?? null,
                    offer_couponCode: post.offer?.couponCode ?? null,
                    offer_redeemOnlineUrl: post.offer?.redeemOnlineUrl ?? null,
                    offer_termsConditions: post.offer?.termsConditions ?? null,
                    scheduled_publish_time: null,
                });
        } catch (error) {
            throw new Error(`Failed to create post in database: ${error.message}`);
        }
    }

    static async saveNewMedia(trx, gmb_id, post_id, media) {
        console.log(`Saving new ${media.length} media for GMB ${gmb_id}, post ${post_id}`);

        try {
            const rows = media.map(m => ({
                gmb_id:              gmb_id,
                post_id:             post_id || null,
                name:                m.name,
                media_format:        m.mediaFormat,
                category:            m.locationAssociation?.category ?? null,
                price_list_item_id:  m.locationAssociation?.priceListItemId ?? null,
                google_url:          m.googleUrl,
                thumbnail_url:       m.thumbnailUrl,
                create_time:         m.createTime,
                // backed_up_time will default to now()
                width_px:            m.dimensions?.widthPixels ?? null,
                height_px:           m.dimensions?.heightPixels ?? null,
                view_count:          m.insights?.viewCount ?? null,
                attribution_json:    m.attribution || null,
                description:         m.description || null,
                source_url:          m.sourceUrl || null,
                data_ref_resource:   m.dataRef?.resourceName || null
            }));
            
            const inserted = await trx(DatabaseTableConstants.GMB_MEDIA_TABLE)
                .insert(rows)
                .returning(['id', 'google_url']);

            await Promise.all(
                inserted.map(async (media) => {
                    const key = `${gmb_id}/${media.id}`;
                    const response = await axios.get(media.google_url, { responseType: 'arraybuffer' });
                    const fileBuffer = response.data;
                    const contentType = response.headers['content-type'];
                    await Utils.uploadMediaToS3(key, fileBuffer, contentType);
                })
            );

        } catch (error) {
            console.error(`Failed to save new media:`, error);
            throw new Error(`Failed to save new media: ${error.message}`);
        }
    }

    static async uploadMediaToS3(key, content, contentType, bucketName = GMB_MEDIA_BUCKET) {
        try {
            const putObjectCommand = new PutObjectCommand({
                Bucket: bucketName,
                Key: key,
                Body: content,
                ContentType: contentType || "application/octet-stream",
            });

            await s3Client.send(putObjectCommand);
        } catch (error) {
            throw new Error(`Failed to upload media to S3: ${error.message}`);
        }
    }
}

export default Utils;
